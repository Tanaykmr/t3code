import { useGT } from "gt-react-native";

import { useAdaptiveWorkspaceLayout } from "../adaptive-workspace-context";
import { useWorkspaceTabControls, useWorkspaceTabsSelector } from "./WorkspaceTabsContext";

export function useWorkspaceCompose() {
  const gt = useGT();
  const workspace = useWorkspaceTabControls();
  const selectedTab = useWorkspaceTabsSelector((state) => state.selectedTab);
  const { startNewTask } = useAdaptiveWorkspaceLayout();
  if (!workspace || (!workspace.settingsOpen && selectedTab === "bots")) return null;
  return { label: gt`New chat`, onPress: startNewTask } as const;
}
