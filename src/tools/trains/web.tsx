// Kondo adapter for the trains page in ./ui (which knows nothing of Kondo).
import { useEffect } from "react";
import { useApi } from "../../web/live.js";
import { Link } from "../../web/router.js";
import type { TrainBoard } from "./core/types.js";
import { TrainsView } from "./ui/TrainsView.js";

const REFRESH_MS = 30_000;

export function TrainsPage() {
  const { data, error, reload } = useApi<TrainBoard>("/api/tools/trains/board");

  useEffect(() => {
    const id = window.setInterval(() => void reload(), REFRESH_MS);
    return () => window.clearInterval(id);
  }, [reload]);

  return (
    <TrainsView
      board={data}
      error={error}
      onRefresh={() => void reload()}
      settings={<Link to="/settings">Settings</Link>}
    />
  );
}
