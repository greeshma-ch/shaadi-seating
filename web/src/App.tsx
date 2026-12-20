import { lazy, Suspense } from "react";
import { PlannerPage } from "./planner/PlannerPage";

const GuestPage = lazy(() =>
  import("./guest/GuestPage").then((m) => ({ default: m.GuestPage }))
);

export function App() {
  const isGuest =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("guest") === "1";
  if (isGuest) {
    return (
      <Suspense fallback={<div className="p-6 text-center text-sm text-[#5C162E]">Loading…</div>}>
        <GuestPage />
      </Suspense>
    );
  }
  return <PlannerPage />;
}

export default App;
