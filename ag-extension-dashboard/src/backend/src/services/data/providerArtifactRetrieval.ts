import axios from 'axios';
import { createHash } from 'crypto';
import { z } from 'zod';
import { rateLimitedUncachedFetch } from '@/services/externalApiGuard';
import { ArtifactIngestionError, preflightRegionalRetrieval, ingestRegionalArtifact } from './regionalArtifactIngestion';

const DAY=86_400_000;
// Inputs are validated ISO calendar dates. Slicing keeps the ES2020 target.
const compactDate=(iso:string)=>iso.slice(0,4)+iso.slice(5,7)+iso.slice(8,10);
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>{
  const d=new Date(v+'T00:00:00.000Z');
  return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===v&&d.getTime()<Date.now()-DAY;
},'Use a real historical date before yesterday');
const shared={
  productVersion:z.string().trim().min(1).max(120),
  gridLatitude:z.number().int().min(-89).max(89),
  gridLongitude:z.number().int().min(-180).max(179),
};
export const providerRetrievalSchema=z.discriminatedUnion('sourceId',[
  z.object({...shared,sourceId:z.literal('nasa-power'),startDate:date,endDate:date}).strict(),
  z.object({...shared,sourceId:z.literal('soilgrids')}).strict(),
]).superRefine((v,ctx)=>{
  if(v.sourceId==='nasa-power'){
    const days=(Date.parse(v.endDate)-Date.parse(v.startDate))/DAY+1;
    if(days<1||days>366)ctx.addIssue({code:'custom',path:['endDate'],message:'Use 1–366 historical days'});
  }
});
type Retrieval=z.infer<typeof providerRetrievalSchema>;
type WeatherRequest=Extract<Retrieval,{sourceId:'nasa-power'}>;
type SoilRequest=Extract<Retrieval,{sourceId:'soilgrids'}>;
const NASA='https://power.larc.nasa.gov/api/temporal/daily/point';
const SOIL='https://rest.isric.org/soilgrids/v2.0/properties/query';
const MAX_BYTES=1_048_576;
const weatherFields={T2M:'temperatureC',PRECTOTCORR:'precipitationMm',RH2M:'relativeHumidityPct'} as const;
const soilFields={phh2o:['ph',10,1],soc:['organicCarbonGPerKg',10,1],nitrogen:['nitrogenMgPerKg',100,1000],
  sand:['sandPct',10,1],silt:['siltPct',10,1],clay:['clayPct',10,1]} as const;
const weatherResponse=z.object({
  properties:z.object({parameter:z.record(z.string(),z.record(z.string(),z.number().finite()))}),
  parameters:z.record(z.string(),z.object({units:z.string()})),
  header:z.object({fill_value:z.number().finite()}),
});
const soilResponse=z.object({properties:z.object({layers:z.array(z.object({
  name:z.string(),unit_measure:z.object({d_factor:z.number().finite().positive()}),
  depths:z.array(z.object({label:z.string(),values:z.object({mean:z.number().finite().nullable()})})),
})).max(30)})});

export function normalizeWeatherResponse(raw:unknown,input:WeatherRequest){
  const value=weatherResponse.parse(raw);
  const expectedUnits:Record<string,string[]>={T2M:['C','°C'],PRECTOTCORR:['mm/day','mm/d'],RH2M:['%']};
  const rows:Array<Record<string,string|number>>=[];
  for(const param of Object.keys(weatherFields)){
    if(!value.properties.parameter[param]||!expectedUnits[param].includes(value.parameters[param]?.units??'')){
      throw new ArtifactIngestionError('Unexpected weather parameters or units',502);
    }
  }
  for(let day=Date.parse(input.startDate);day<=Date.parse(input.endDate);day+=DAY){
    const observedOn=new Date(day).toISOString().slice(0,10);
    const key=compactDate(observedOn);
    const row:Record<string,string|number>={observedOn};
    for(const [param,field] of Object.entries(weatherFields)){
      const observation=value.properties.parameter[param][key];
      if(observation!==undefined&&observation!==value.header.fill_value)row[field]=observation;
    }
    // Never invent an observation for a completely missing requested day.
    if(Object.keys(row).length===1)throw new ArtifactIngestionError('Weather response has an empty requested day',502);
    rows.push(row);
  }
  return rows;
}
export function normalizeSoilResponse(raw:unknown){
  const value=soilResponse.parse(raw);
  const row:Record<string,string|number>={depth:'0-5cm'};
  for(const [property,[field,factor,multiplier]] of Object.entries(soilFields)){
    const layers=value.properties.layers.filter(l=>l.name===property);
    if(layers.length!==1||layers[0].unit_measure.d_factor!==factor){
      throw new ArtifactIngestionError('Unexpected soil property or conversion factor',502);
    }
    const depths=layers[0].depths.filter(d=>d.label==='0-5cm');
    if(depths.length!==1)throw new ArtifactIngestionError('Requested soil depth missing or ambiguous',502);
    const mean=depths[0].values.mean;
    if(mean!==null)row[field]=mean/factor*multiplier;
  }
  if(Object.keys(row).length===1)throw new ArtifactIngestionError('No valid soil observations',502);
  return [row];
}

function weatherUrl(input:WeatherRequest){
  const url=new URL(NASA);
  url.search=new URLSearchParams({parameters:Object.keys(weatherFields).join(','),community:'AG',
    longitude:String(input.gridLongitude),latitude:String(input.gridLatitude),
    start:compactDate(input.startDate),end:compactDate(input.endDate),format:'JSON',
    'time-standard':'LST'}).toString();
  return url;
}
function soilUrl(input:SoilRequest){
  const url=new URL(SOIL);
  url.searchParams.set('lon',String(input.gridLongitude));
  url.searchParams.set('lat',String(input.gridLatitude));
  for(const property of Object.keys(soilFields))url.searchParams.append('property',property);
  url.searchParams.set('depth','0-5cm');
  url.searchParams.set('value','mean');
  return url;
}
function requireEnabled(sourceId:Retrieval['sourceId']){
  const enabled=sourceId==='nasa-power'?process.env.AG_DATA_NASA_POWER_FETCH_ENABLED:process.env.AG_DATA_SOILGRIDS_FETCH_ENABLED;
  if(enabled!=='true')throw new ArtifactIngestionError('Provider fetching is not available until operator verification is complete',503);
}
async function retrieveBytes(url:URL,sourceId:Retrieval['sourceId']):Promise<Buffer>{
  return rateLimitedUncachedFetch(sourceId==='nasa-power'?'nasaPower':'soilGrids',async(signal)=>{
    const transportSignal=AbortSignal.any([signal,AbortSignal.timeout(20_000)]);
    transportSignal.throwIfAborted();
    const result=await axios.get<ArrayBuffer>(url.toString(),{
      responseType:'arraybuffer',timeout:15_000,signal:transportSignal,
      maxRedirects:0,maxContentLength:MAX_BYTES,headers:{Accept:'application/json'},
    });
    transportSignal.throwIfAborted();
    const data=Buffer.from(result.data);
    if(!data.length||data.length>MAX_BYTES)throw new ArtifactIngestionError('Provider response size invalid',502);
    return data;
  });
}
export async function retrieveRegionalArtifact(principal:string,raw:unknown){
  const input=providerRetrievalSchema.parse(raw);
  requireEnabled(input.sourceId);
  const policyId=await preflightRegionalRetrieval(principal,input.sourceId,input.productVersion);
  const url=input.sourceId==='nasa-power'?weatherUrl(input):soilUrl(input);
  const bytes=await retrieveBytes(url,input.sourceId);
  const retrievedAt=new Date().toISOString();
  const response:unknown=JSON.parse(bytes.toString('utf8'));
  const observations=input.sourceId==='nasa-power'?normalizeWeatherResponse(response,input):normalizeSoilResponse(response);
  requireEnabled(input.sourceId);
  return ingestRegionalArtifact(principal,{sourceId:input.sourceId,productVersion:input.productVersion,
    gridLatitude:input.gridLatitude,gridLongitude:input.gridLongitude,sourceReference:url.origin+url.pathname,
    upstreamArtifactHash:createHash('sha256').update(bytes).digest('hex'),observations},
    {policyId,retrievedAt,requestMetadata:{...input,timeStandard:input.sourceId==='nasa-power'?'LST':'not_applicable',
      sampling:'modelled_point_not_regional_average'}});
}
