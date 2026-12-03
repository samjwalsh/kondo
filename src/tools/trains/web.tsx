import { useEffect } from "react";
import { Card } from "../../web/components.js";
import { ago } from "../../web/format.js";
import { useApi } from "../../web/live.js";
import { Link } from "../../web/router.js";
import type { Departure, TrainBoard } from "./shared.js";

const REFRESH_MS = 30_000;

function lateClass(late: number) {
  return late >= 5 ? "bad" : late > 0 ? "warn" : "good";
}

function Why({ d, feeder }: { d: Departure; feeder: string }) {
  if (!d.startsHere) return <span className="muted">Passing through: Irish Rail's time</span>;
  if (!d.incoming) return <span className="muted">{d.note}</span>;
  const i = d.incoming;
  return (
    <span className="muted">
      Formed by {i.code} from {i.origin}
      {i.late > 0 ? ` (${i.late} min late)` : ""}: in ~{i.expected}, {i.basis}
      {i.lastLocation ? ` · ${i.lastLocation}` : ` · not yet at ${feeder}'s board`}
    </span>
  );
}

export function TrainsPage() {
  const { data: board, error, reload } = useApi<TrainBoard>("/api/tools/trains/board");

  useEffect(() => {
    const id = window.setInterval(() => void reload(), REFRESH_MS);
    return () => window.clearInterval(id);
  }, [reload]);

  return (
    <>
      <div className="page-head">
        <h1>Trains{board?.station ? ` from ${board.station}` : ""}</h1>
        <button type="button" onClick={() => void reload()}>
          Refresh
        </button>
      </div>
      <p className="muted">
        Irish Rail shows the timetabled time for trains that start here until they leave. They can't
        leave until the train that forms them comes in, so Kondo takes that train's time at{" "}
        {board?.feeder ?? "the station before"}, adds the run and a turnaround.
      </p>
      {error && <p className="bad">{error}</p>}
      {!board && !error && <p className="muted">Loading…</p>}
      {board?.error && <p className="bad">{board.error}</p>}

      {board && !board.error && (
        <Card title="Departures" actions={<Link to="/settings">Settings</Link>}>
          {board.departures.length === 0 ? (
            <p className="muted">No departures in the next 90 minutes.</p>
          ) : (
            <table className="tracks trains">
              <tbody>
                {board.departures.map((d) => (
                  <tr key={`${d.code}-${d.scheduled}`}>
                    <td>
                      <strong className={lateClass(d.late)}>{d.predicted}</strong>
                      {d.predicted !== d.scheduled && (
                        <div className="muted small">
                          <s>{d.scheduled}</s>
                        </div>
                      )}
                    </td>
                    <td>
                      <strong>{d.destination}</strong>{" "}
                      <span className={lateClass(d.late)}>
                        {d.late > 0 ? `${d.late} min late` : "on time"}
                      </span>
                      {d.irishRail !== d.predicted && (
                        <span className="muted small"> · Irish Rail says {d.irishRail}</span>
                      )}
                      <div className="small">
                        <Why d={d} feeder={board.feeder} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="muted small">Updated {ago(board.fetchedAt)}, every 30 seconds.</p>
        </Card>
      )}
    </>
  );
}
