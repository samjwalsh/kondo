# Trains

Live trains between two Irish Rail stations, both ways, built for Greystones ↔ Dublin Pearse.
It's not a media tool. It lives in Kondo for now and is meant to move out one day.

## Layout

| Path | What | Depends on |
| --- | --- | --- |
| `core/irishrail.ts` | Irish Rail's public realtime API (station boards, train movements) and its XML | `fetch` |
| `core/predict.ts` | Movements → journeys, positions and corrected times (pure) | nothing |
| `core/service.ts` | Fetching and caching for one board | the two above |
| `core/types.ts` | The board a page gets | nothing |
| `ui/TrainsView.tsx`, `ui/trains.css` | The page | React |
| `server.ts` | Kondo adapter: settings, `GET /api/tools/trains/board`, dashboard card | Kondo |
| `web.tsx` | Kondo adapter: fetches the board, refreshes every 30 s | Kondo |

Only `server.ts` and `web.tsx` may import from Kondo; `test/trains/boundary.test.ts` fails
otherwise. To move it out, keep `core/` and `ui/`, then replace the two adapters with a small
server that serves `new TrainService(config).get()` as JSON and a page that renders
`<TrainsView board=… />`. Kondo's own registration is one line each in `src/tools/server.ts` and
`src/tools/web.ts`, and the tests are in `test/trains/`.

## How the times are worked out

- **Which trains:** every train on the terminus's board for the next 2 hours, plus trains at the
  far end heading away from the terminus (they've already left it). Each one's movements are
  read, and only trains calling at both ends are kept (cached per train per day).
- **Coming in** (towards the terminus): when it actually left the station before (Bray), plus
  the run time (10 min). Before it gets there, its expected departure from Bray is used instead.
- **Starting at the terminus:** it can't leave before the train that forms it is in. Irish Rail
  publishes no pairing, so each departure is paired with the last train due in after the
  previous departure (at most 60 min before). Once the train is in, the departure's own
  movements record when (`Arrival` on its origin), and that's used instead. It's expected to
  leave at the later of the timetable and (in + turnaround), and all its later stops move back by
  the same amount.
- **Running trains:** Irish Rail's own expected times.
