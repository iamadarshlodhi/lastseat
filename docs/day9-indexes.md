# Day 9 - PostgreSQL Index Design & Benchmark Results

Tested against `lastseat_perf` (`5,000` users, `20` events, `500,000` seats, `999,843` bookings - ~30% `confirmed`, ~70% `cancelled`). All timings are warm-cache (2nd run) `EXPLAIN (ANALYZE, BUFFERS)` results.

## Benchmark Summary

| Query | Before | After | Plan (`Before -> After`) | Index Size | Decision |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **My bookings** (`WHERE user_id = 42 ORDER BY created_at DESC LIMIT 20`) | `32.637 ms` | `0.041 ms` | `Parallel Seq Scan` + `Sort` -> `Index Scan` (`bookings_user_created_idx`) | `30 MB` | **Kept** |
| **Sold count** (`WHERE event_id = 1 AND status = 'confirmed'`) | `39.807 ms` | `1.206 ms` | `Parallel Seq Scan` + `Aggregate` -> `Index Only Scan` (`bookings_event_confirmed_idx`, `Heap Fetches: 0`) | `2,064 kB` | **Kept** |
| **Seat map** (`SELECT id, label, status FROM seats WHERE event_id = 1 ORDER BY id`) | `17.422 ms` | `7.032 ms` | `Bitmap Index Scan` + `Sort` -> `Bitmap Index Scan` + `Sort` (`seats_event_id_id_idx`) | `15 MB` | **Dropped** |
| **20K-row insert** (`INSERT ... SELECT ... 'cancelled'`) | `226.166 ms` (`35.1 ms` insert) | `253.887 ms` (`48.0 ms` insert) | Buffer hits doubled (`61,282 -> 121,144`) due to B-tree maintenance | `+33 MB` (`113 MB -> 146 MB`) | - |

## Key Findings

1. **Column Order Matters (`(user_id, created_at DESC)` vs. `(created_at, user_id)`):**
   B-tree indexes sort lexicographically by the leading column first. Putting the equality filter (`user_id`) first groups all rows for a user contiguously in `created_at DESC` order, letting PostgreSQL fetch the top 20 rows in `0.041 ms` (`26` shared buffer hits) with no `Sort` node. Reversing the columns to `(created_at, user_id)` orders entries globally by timestamp across all users, scattering a single user's bookings across the entire index so the planner refuses to use it.
2. **Partial Index Efficiency (`WHERE status = 'confirmed'`):**
   Filtering out the ~70% cancelled bookings shrinks the index to `2,064 kB` (vs. `30 MB` for a full-table index), enables a true `Index Only Scan` (`Heap Fetches: 0`) after `VACUUM (ANALYZE)`, and incurs zero index-write overhead on cancelled rows.
3. **Why `seats_event_id_id_idx` Was Dropped:**
   Because `SELECT id, label, status` requires non-indexed columns (`label`, `status`) for 25,000 rows, PostgreSQL still chose a `Bitmap Heap Scan` + in-memory `Sort` rather than 25,000 random heap lookups. Since `seats_event_id_label_key` already indexes `(event_id, label)` and seat maps will be cached in Redis, keeping a redundant `15 MB` index is not justified.
4. **Write & Storage Cost:**
   Adding the two kept `bookings` indexes increased total relation size from `113 MB` to `146 MB` (`+33 MB`) and added `+27.7 ms` (`+12.2%`) to a 20,000-row bulk insert (`~1.4 us` per row).
