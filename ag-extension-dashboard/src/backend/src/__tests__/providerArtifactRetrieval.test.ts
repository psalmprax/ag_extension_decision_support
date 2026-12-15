import axios from 'axios';
import { createHash } from 'crypto';
import { rateLimitedUncachedFetch } from '@/services/externalApiGuard';
import { providerRetrievalSchema, normalizeWeatherResponse, normalizeSoilResponse, retrieveRegionalArtifact } from '@/services/data/providerArtifactRetrieval';
import { preflightRegionalRetrieval, ingestRegionalArtifact } from '@/services/data/regionalArtifactIngestion';

jest.mock('axios');
jest.mock('@/services/externalApiGuard',()=>({rateLimitedUncachedFetch:jest.fn()}));
jest.mock('@/services/data/regionalArtifactIngestion',()=>{
  const actual=jest.requireActual('@/services/data/regionalArtifactIngestion');
  return {...actual,preflightRegionalRetrieval:jest.fn(),ingestRegionalArtifact:jest.fn()};
});
const request={sourceId:'nasa-power' as const,productVersion:'reviewed-release',gridLatitude:-13,gridLongitude:34,
    startDate:'2025-01-01',endDate:'2025-01-02'};
const weather={
  properties:{parameter:{T2M:{'20250101':25,'20250102':-999},PRECTOTCORR:{'20250101':4,'20250102':8},RH2M:{'20250101':60,'20250102':65}}},
  parameters:{T2M:{units:'C'},PRECTOTCORR:{units:'mm/day'},RH2M:{units:'%'}},header:{fill_value:-999},
};
const soil={properties:{layers:[
  ['phh2o',10,65],['soc',10,180],['nitrogen',100,125],['sand',10,400],['silt',10,350],['clay',10,250],
].map(([name,d_factor,mean])=>({name,unit_measure:{d_factor},depths:[{label:'0-5cm',values:{mean}}]}))}};
const prior=process.env.AG_DATA_NASA_POWER_FETCH_ENABLED;
let operation: AbortController;
beforeEach(()=>{
  jest.resetAllMocks();
  operation=new AbortController();
  jest.mocked(rateLimitedUncachedFetch).mockImplementation(async<T>(_name:string,work:(signal:AbortSignal)=>Promise<T>):Promise<T>=>work(operation.signal));
  process.env.AG_DATA_NASA_POWER_FETCH_ENABLED='true';
});
afterEach(()=>{
  if(prior===undefined)delete process.env.AG_DATA_NASA_POWER_FETCH_ENABLED;
  else process.env.AG_DATA_NASA_POWER_FETCH_ENABLED=prior;
});
it('refuses private precision, impossible dates and excessive date windows',()=>{
  expect(providerRetrievalSchema.safeParse({...request,gridLatitude:-13.25}).success).toBe(false);
  expect(providerRetrievalSchema.safeParse({...request,startDate:'2025-02-30'}).success).toBe(false);
  expect(providerRetrievalSchema.safeParse({...request,startDate:'2020-01-01'}).success).toBe(false);
  expect(providerRetrievalSchema.safeParse({...request,farmerId:'private'}).success).toBe(false);
});
it('normalizes the provider fill value without inventing measurements',()=>{
  expect(normalizeWeatherResponse(weather,request)).toEqual([
    {observedOn:'2025-01-01',temperatureC:25,precipitationMm:4,relativeHumidityPct:60},
    {observedOn:'2025-01-02',precipitationMm:8,relativeHumidityPct:65},
  ]);
  expect(()=>normalizeWeatherResponse({...weather,parameters:{...weather.parameters,T2M:{units:'F'}}},request)).toThrow('units');
  expect(()=>normalizeWeatherResponse(weather,{...request,endDate:'2025-01-03'})).toThrow('empty requested day');
});
it('requires the exact requested soil depth and documented conversion factors',()=>{
  expect(normalizeSoilResponse(soil)).toEqual([{depth:'0-5cm',ph:6.5,organicCarbonGPerKg:18,nitrogenMgPerKg:1250,sandPct:40,siltPct:35,clayPct:25}]);
  const wrongDepth={properties:{layers:soil.properties.layers.map(l=>({...l,depths:[{label:'5-15cm',values:{mean:65}}]}))}};
  expect(()=>normalizeSoilResponse(wrongDepth)).toThrow('depth');
});
it('blocks all retrieval without the flag and rejects missing rights before network access',async()=>{
  delete process.env.AG_DATA_NASA_POWER_FETCH_ENABLED;
  await expect(retrieveRegionalArtifact('admin',request)).rejects.toMatchObject({status:503,message:expect.stringContaining('is not available')});
  expect(preflightRegionalRetrieval).not.toHaveBeenCalled();
  process.env.AG_DATA_NASA_POWER_FETCH_ENABLED='true';
  jest.mocked(preflightRegionalRetrieval).mockRejectedValueOnce(new Error('rights denied'));
  await expect(retrieveRegionalArtifact('admin',request)).rejects.toThrow('rights denied');
  expect(axios.get).not.toHaveBeenCalled();
});
it('hashes the actual response bytes and binds persistence to the preflight policy',async()=>{
  jest.mocked(preflightRegionalRetrieval).mockResolvedValueOnce('policy-id');
  const bytes=Buffer.from(JSON.stringify(weather));
  jest.mocked(axios.get).mockResolvedValueOnce({data:bytes});
  jest.mocked(ingestRegionalArtifact).mockResolvedValueOnce({runId:'run',recordsReceived:2,recordsStored:2,replayed:false});
  await expect(retrieveRegionalArtifact('admin',request)).resolves.toMatchObject({recordsStored:2});
  const [url,options]=jest.mocked(axios.get).mock.calls[0];
  const requestedUrl=new URL(url);
  expect(requestedUrl.hostname).toBe('power.larc.nasa.gov');
  expect(requestedUrl.searchParams.get('start')).toBe('20250101');
  expect(requestedUrl.searchParams.get('end')).toBe('20250102');
  expect(options).toMatchObject({maxRedirects:0,maxContentLength:1048576,responseType:'arraybuffer'});
  expect(ingestRegionalArtifact).toHaveBeenCalledWith('admin',expect.objectContaining({
    upstreamArtifactHash:createHash('sha256').update(bytes).digest('hex'),
    productVersion:'reviewed-release',sourceReference:'https://power.larc.nasa.gov/api/temporal/daily/point',
  }),expect.objectContaining({policyId:'policy-id',requestMetadata:expect.objectContaining({sampling:'modelled_point_not_regional_average'})}));
});

it('does not persist or normalize an upstream response after the operation is aborted',async()=>{
  jest.mocked(preflightRegionalRetrieval).mockResolvedValueOnce('policy-id');
  jest.mocked(axios.get).mockImplementationOnce(async(_url,options)=>{
    expect(options?.signal?.aborted).toBe(false);
    operation.abort(new Error('operation cancelled'));
    expect(options?.signal?.aborted).toBe(true);
    return {data:Buffer.from(JSON.stringify(weather))};
  });
  await expect(retrieveRegionalArtifact('admin',request)).rejects.toThrow('operation cancelled');
  expect(ingestRegionalArtifact).not.toHaveBeenCalled();
});
it('does not contact the provider when the shared operation deadline has already expired',async()=>{
  jest.mocked(preflightRegionalRetrieval).mockResolvedValueOnce('policy-id');
  operation.abort(new Error('operation cancelled'));
  await expect(retrieveRegionalArtifact('admin',request)).rejects.toThrow('operation cancelled');
  expect(axios.get).not.toHaveBeenCalled();
  expect(ingestRegionalArtifact).not.toHaveBeenCalled();
});
