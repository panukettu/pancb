import { StudioShell } from "./studio/StudioShell.tsx";
import { UnifiedViewport } from "./viewport/UnifiedViewport.tsx";

export function App() {
  return <StudioShell Viewport={UnifiedViewport} />;
}
