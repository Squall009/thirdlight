-- Perfetto trace_processor query TRACE -f tools/perf/gc-hitches.sql
-- Report top-level GC pauses on CrRendererMain and DedicatedWorker threads
-- (excluding background marking/sweeping workers) over 4 ms plus top 20 pauses.
WITH gc_raw AS (
  SELECT s.id, s.parent_id, s.ts, s.dur, s.thread_dur, s.name, h.name AS thread_name
  FROM slice s
  JOIN thread_track t ON t.id = s.track_id
  JOIN thread h USING (utid)
  WHERE s.dur > 0
    AND (h.name = 'CrRendererMain' OR h.name LIKE 'DedicatedWorker%')
    AND (
      s.category LIKE '%v8.gc%'
      OR s.name IN (
        'MajorGC',
        'MinorGC',
        'V8.GCScavenger',
        'V8.GCCompactor',
        'V8.GCIncrementalMarking',
        'V8.GCFinalizeMC',
        'BlinkGC.AtomicPhase'
      )
      OR s.name LIKE 'V8.GC_%'
      OR s.name LIKE 'CppGC.%'
    )
), gc_top AS (
  SELECT r.id, r.ts, r.dur, r.thread_dur, r.name, r.thread_name,
         row_number() OVER (ORDER BY r.dur DESC, r.ts) AS severity
  FROM gc_raw r
  LEFT JOIN gc_raw p ON p.id = r.parent_id
  WHERE p.id IS NULL
), stats AS (
  SELECT count(*) AS total_count,
         coalesce(sum(CASE WHEN dur > 4000000 THEN 1 ELSE 0 END), 0) AS over_4ms_count,
         round(coalesce(sum(dur), 0) / 1e6, 3) AS total_ms,
         round(coalesce(max(dur), 0) / 1e6, 3) AS max_ms,
         coalesce(sum(CASE WHEN thread_name = 'CrRendererMain' AND dur > 4000000 THEN 1 ELSE 0 END), 0) AS main_over_4ms_count,
         round(coalesce(max(CASE WHEN thread_name = 'CrRendererMain' THEN dur END), 0) / 1e6, 3) AS main_max_ms,
         round(coalesce(sum(CASE WHEN thread_name = 'CrRendererMain' THEN dur ELSE 0 END), 0) / 1e6, 3) AS main_total_ms
  FROM gc_top
)
SELECT round((g.ts - trace_start()) / 1e9, 3) AS seconds,
       g.thread_name,
       g.name AS gc_name,
       round(g.dur / 1e6, 3) AS dur_ms,
       round(g.thread_dur / 1e6, 3) AS cpu_ms,
       st.total_count,
       st.over_4ms_count,
       st.total_ms,
       st.max_ms,
       st.main_over_4ms_count,
       st.main_max_ms,
       st.main_total_ms
FROM gc_top g
CROSS JOIN stats st
WHERE g.dur > 4000000 OR g.severity <= 20
ORDER BY g.severity;
