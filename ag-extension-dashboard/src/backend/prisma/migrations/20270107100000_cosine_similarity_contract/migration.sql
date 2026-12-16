-- One extension-independent implementation for the legacy array routine.
-- The active HNSW retrieval path uses native vector distance and is unchanged.
-- Invalid inputs return 0, consistent with the earlier null/mismatch contract.
CREATE OR REPLACE FUNCTION public.cosine_similarity(a float8[], b float8[])
RETURNS float8
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
    scale_a numeric := 0;
    scale_b numeric := 0;
    x numeric;
    y numeric;
    dot_product numeric := 0;
    magnitude_a numeric := 0;
    magnitude_b numeric := 0;
    i integer;
BEGIN
    IF a IS NULL OR b IS NULL
       OR COALESCE(array_ndims(a), 0) <> 1
       OR COALESCE(array_ndims(b), 0) <> 1
       OR array_lower(a, 1) <> 1 OR array_lower(b, 1) <> 1
       OR cardinality(a) <> cardinality(b)
    THEN
        RETURN 0;
    END IF;

    FOR i IN 1..cardinality(a) LOOP
        IF a[i] IS NULL OR b[i] IS NULL
           OR a[i] IN ('NaN'::float8, 'Infinity'::float8, '-Infinity'::float8)
           OR b[i] IN ('NaN'::float8, 'Infinity'::float8, '-Infinity'::float8)
        THEN
            RETURN 0;
        END IF;
        scale_a := greatest(scale_a, abs(a[i]::numeric));
        scale_b := greatest(scale_b, abs(b[i]::numeric));
    END LOOP;

    IF scale_a = 0 OR scale_b = 0 THEN
        RETURN 0;
    END IF;

    -- Scale independently before accumulating. Numeric arithmetic avoids
    -- float4 conversion loss and float8 overflow on very large components.
    FOR i IN 1..cardinality(a) LOOP
        x := a[i]::numeric / scale_a;
        y := b[i]::numeric / scale_b;
        dot_product := dot_product + x * y;
        magnitude_a := magnitude_a + x * x;
        magnitude_b := magnitude_b + y * y;
    END LOOP;

    RETURN greatest(-1::numeric, least(1::numeric,
        dot_product / sqrt(magnitude_a * magnitude_b)))::float8;
END;
$$;
