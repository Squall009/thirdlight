-- Perfetto trace_processor query TRACE -f tools/perf/webgpu-flushes.sql
-- Keep the worst flush even on a clean run. Only attribute work nested on
-- the same thread. A concurrent worker compile need not block presentation.
WITH flush AS (
  SELECT s.id, s.ts, s.dur, s.thread_dur,
         row_number() OVER (ORDER BY s.dur DESC, s.ts) AS severity
  FROM slice s JOIN thread_track t ON t.id = s.track_id JOIN thread h USING (utid)
  WHERE h.name = 'CrGpuMain' AND s.name = 'WebGPU' AND s.dur > 0
), slow AS (
  SELECT * FROM flush WHERE dur > 100000000 OR severity = 1
), native AS (
  SELECT f.id, n.name, n.dur,
         row_number() OVER (PARTITION BY f.id ORDER BY n.dur DESC, n.depth DESC) AS cost
  FROM slow f JOIN descendant_slice(f.id) n
  WHERE n.category = 'gpu.dawn' AND n.dur > 0
)
SELECT round((f.ts - trace_start()) / 1e9, 3) AS seconds,
       round(f.dur / 1e6, 3) AS flush_ms, round(f.thread_dur / 1e6, 3) AS cpu_ms,
       round((SELECT max(d.dur) FROM slice d WHERE d.name = 'StartDrawToSwapStart'
              AND d.ts < f.ts + f.dur AND d.ts + d.dur > f.ts) / 1e6, 3) AS draw_ms,
       n.name AS longest_dawn_scope, round(n.dur / 1e6, 3) AS scope_ms
FROM slow f LEFT JOIN native n ON n.id = f.id AND n.cost = 1
ORDER BY f.severity;
