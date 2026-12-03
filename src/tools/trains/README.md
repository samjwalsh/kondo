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

- **Which trains:** every train on the terminus's and the far end's boards (Irish Rail caps
  boards at 90 minutes ahead). Each one's movements are read, 6 at a time, and only trains
  calling at both ends are kept (a route is looked up once per train per day).
- **Coming in** (towards the terminus): when it actually left the station before (Bray), plus
  the run time (9 min: the median of 16 trains on 3 Dec 2026, 8.4–13.8). Before it gets there,
  its expected departure from Bray is used instead.
- **Starting at the terminus:** it can't leave before the train that forms it is in. Irish Rail
  publishes no pairing, so each departure is paired with the last train due in after the
  previous departure (at most 60 min before). Once the train is in, the departure's own
  movements record when (`Arrival` on its origin), and that's used instead. It's expected to
  leave at the later of the timetable and (in + turnaround), and all its later stops move back by
  the same amount.
- **Running trains:** Irish Rail's own expected times.

## The page

A direction toggle (towards the far end before 14:00, back after). Then a big card for the next
train you can still catch: from the terminus, "leave home by" (door-to-platform setting) and a
strip showing the train that forms it; from the far end, when it leaves. Below that are lists of
the next trains and of trains already on the way. Tapping a row shows why, and "I'm on this
train" pins it: "Your train" then shows where it is on the whole line and its remaining stops,
until it arrives. The pin is kept in the browser (`localStorage`), so it needs no server state.
"The line" (closed by default, remembered in the browser) shows the whole stretch for the chosen
direction, top to bottom in the direction of travel, with each train labelled by when it left
("17:26 +8") and the pinned train highlighted. Tapping a train opens its details and the pin
button.
