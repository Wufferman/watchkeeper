import { api } from "../api.js";
import { Link } from "../router.js";
import { act } from "../ui.js";

/** The demo runs the real engine in the browser; nothing leaves the page. */
export function DemoBanner() {
  return (
    <div className="demo-banner">
      <strong>Demo</strong>
      <span className="hide-sm">
        The real Watchkeeper engine, running in your browser with simulated checks. Changes stay in this tab.
      </span>
      <button
        onClick={() =>
          void act(
            () => api.post("/api/demo/outage/db"),
            "The database is down: watch the incident open and its dependents join it",
          )
        }
      >
        Break the database
      </button>
      <Link to="/status/acme">Public status page</Link>
      <a href="https://github.com/Wufferman/watchkeeper">Source</a>
    </div>
  );
}
