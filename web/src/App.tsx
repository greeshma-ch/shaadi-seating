import { GuestPage } from "./guest/GuestPage";
import { PlannerPage } from "./planner/PlannerPage";

export function App() {
  const isGuest =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("guest") === "1";
  return isGuest ? <GuestPage /> : <PlannerPage />;
}

export default App;
