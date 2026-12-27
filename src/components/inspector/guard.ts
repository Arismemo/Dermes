import { createContext, useContext, useLayoutEffect, type MutableRefObject } from "react";

export interface PanelState {
  dirty: boolean;
  busy?: boolean;
  back?: () => void;
  // A nested confirmation must unwind before offering to discard unsaved form contents.
  cancelConfirmation?: () => void;
}

export const InspectorContext = createContext<{
  state: MutableRefObject<PanelState>;
  request: (action: () => void) => void;
} | null>(null);

export function useInspectorGuard(panel: PanelState) {
  const context = useContext(InspectorContext);
  if (!context) throw new Error("缺少档案台");
  const { state, request } = context;
  useLayoutEffect(() => {
    state.current = panel;
    return () => { state.current = { dirty: false }; };
  }, [state, panel]);
  return request;
}
