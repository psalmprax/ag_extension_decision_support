import {
  chirpsMonthlyUrl,
  ChirpsRainfallService,
  parseGdalXyzOutput,
} from '@/services/data/chirpsRainfallService';

describe('CHIRPS v3 Africa monthly point extraction', () => {
  it('builds the official publisher-hosted monthly GeoTIFF URL', () => {
    expect(chirpsMonthlyUrl('2026-10')).toBe(
      'https://data.chc.ucsb.edu/products/CHIRPS/v3.0/monthly/africa/tifs/chirps-v3.0.2026.10.tif',
    );
  });

  it('rejects invalid month names rather than interpolating arbitrary URLs', () => {
    expect(() => chirpsMonthlyUrl('2026-13')).toThrow('month must be YYYY-MM');
    expect(() => chirpsMonthlyUrl('../private')).toThrow('month must be YYYY-MM');
  });

  it('parses one XYZ pixel and retains rainfall precision', () => {
    expect(parseGdalXyzOutput('36.75 -1.25 123.456\n')).toBe(123.46);
  });

  it.each(['', '36.75 -1.25 -9999', '36.75 -1.25 NaN', '36.75 -1.25 2501'])(
    'rejects missing or invalid pixel output: %s',
    output => expect(() => parseGdalXyzOutput(output)).toThrow(),
  );

  it('rejects points outside the Africa product coverage', async () => {
    await expect(ChirpsRainfallService.getMonthly(51.5, -0.1, '2026-10'))
      .rejects.toThrow('coordinates within');
  });

  it('rejects a future month rather than requesting unpublished data', async () => {
    await expect(ChirpsRainfallService.getMonthly(6.5, 3.4, '2099-01'))
      .rejects.toThrow('Future months');
  });
});
