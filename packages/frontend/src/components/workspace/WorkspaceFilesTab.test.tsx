import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkspaceFilesTab } from "./WorkspaceFilesTab";
import * as api from "../../lib/api";

vi.mock("../../lib/api", () => ({
  connectWorkspaceEvents: vi.fn(),
  createFileManagerEntry: vi.fn(),
  deleteFileManagerEntry: vi.fn(),
  getWorkspaceTree: vi.fn(),
  moveFileManagerEntry: vi.fn(),
  uploadFileManagerEntries: vi.fn(),
}));

const rootNodes = [
  { name: "src", path: "src", type: "directory" as const },
  { name: "README.md", path: "README.md", type: "file" as const },
];

const srcChildren = [
  { name: "index.ts", path: "src/index.ts", type: "file" as const },
  { name: "components", path: "src/components", type: "directory" as const },
];

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.connectWorkspaceEvents).mockImplementation(async function* () {});
  vi.mocked(api.createFileManagerEntry).mockResolvedValue({ path: "new-folder" });
  vi.mocked(api.deleteFileManagerEntry).mockResolvedValue();
  vi.mocked(api.moveFileManagerEntry).mockResolvedValue({ path: "src/README.md" });
  vi.mocked(api.uploadFileManagerEntries).mockResolvedValue({ uploaded: [], rejected: [] });
});

describe("WorkspaceFilesTab", () => {
  it("shows loading state while the initial fetch is in progress", () => {
    vi.mocked(api.getWorkspaceTree).mockReturnValue(new Promise(() => {}));

    renderWithRouter();

    expect(screen.getByText("Loading files...")).toBeInTheDocument();
  });

  it("shows error state when the initial fetch fails", async () => {
    vi.mocked(api.getWorkspaceTree).mockRejectedValueOnce(new Error("Failed root load"));

    renderWithRouter();

    expect(await screen.findByText("Failed root load")).toBeInTheDocument();
  });

  it("shows empty state when the root returns no nodes", async () => {
    vi.mocked(api.getWorkspaceTree).mockResolvedValueOnce([]);

    renderWithRouter();

    expect(await screen.findByText("No files in workspace")).toBeInTheDocument();
  });

  it("renders file and directory nodes from the API response", async () => {
    vi.mocked(api.getWorkspaceTree).mockResolvedValueOnce(rootNodes);

    renderWithRouter();

    expect(
      await screen.findByText(
        "Drop files here to upload. Drag files into message area to mention.",
      ),
    ).toBeInTheDocument();
    expect(await screen.findByText("src")).toBeInTheDocument();
    expect(screen.getByText("README.md")).toBeInTheDocument();
  });

  it("adds a file as an artifact and never offers the action for a directory", async () => {
    vi.mocked(api.getWorkspaceTree).mockResolvedValueOnce(rootNodes);
    const onAddArtifact = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();

    renderWithRouter({ onAddArtifact });

    expect(await screen.findByRole("button", { name: "Add README.md as artifact" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Add src as artifact" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add README.md as artifact" }));

    expect(onAddArtifact).toHaveBeenCalledWith({ name: "README.md", path: "README.md" });
    expect(screen.getByRole("status")).toHaveTextContent("README.md added as an artifact.");
    expect(
      screen.getByRole("button", { name: /^README.md$/i }).parentElement?.className,
    ).not.toContain("text-accent");
  });

  it("shows an artifact registration error and allows retry", async () => {
    vi.mocked(api.getWorkspaceTree).mockResolvedValueOnce(rootNodes);
    const onAddArtifact = vi
      .fn()
      .mockRejectedValueOnce(new Error("Artifact registration failed"))
      .mockResolvedValueOnce(undefined);
    const user = userEvent.setup();

    renderWithRouter({ onAddArtifact });
    const action = await screen.findByRole("button", { name: "Add README.md as artifact" });
    await user.click(action);

    expect(await screen.findByRole("alert")).toHaveTextContent("Artifact registration failed");
    expect(action).toBeEnabled();
    await user.click(action);
    expect(onAddArtifact).toHaveBeenCalledTimes(2);
  });

  it("keeps artifact registration pending while an unrelated delete completes", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.mocked(api.getWorkspaceTree)
      .mockResolvedValueOnce(rootNodes)
      .mockResolvedValueOnce(rootNodes);
    let resolveArtifact: (() => void) | undefined;
    const onAddArtifact = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveArtifact = resolve;
        }),
    );
    const user = userEvent.setup();

    renderWithRouter({ onAddArtifact });
    const artifactAction = await screen.findByRole("button", {
      name: "Add README.md as artifact",
    });
    await user.click(artifactAction);
    expect(artifactAction).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Delete src" }));
    await waitFor(() => expect(api.deleteFileManagerEntry).toHaveBeenCalled());
    expect(artifactAction).toBeDisabled();

    act(() => resolveArtifact?.());
    await waitFor(() => expect(artifactAction).toBeEnabled());
  });

  it("hides critical entries from the workspace file tab", async () => {
    vi.mocked(api.getWorkspaceTree).mockResolvedValueOnce([
      ...rootNodes,
      {
        name: "AGENTS.md",
        path: "AGENTS.md",
        type: "file",
        isCritical: true,
        criticalReason: "Protected",
      },
    ]);

    renderWithRouter();

    expect(await screen.findByText("src")).toBeInTheDocument();
    expect(screen.queryByText("AGENTS.md")).not.toBeInTheDocument();
  });

  it("toggles protected file visibility without refetching", async () => {
    vi.mocked(api.getWorkspaceTree).mockResolvedValue([
      { name: "AGENTS.md", path: "AGENTS.md", type: "file", isCritical: true },
    ]);
    const user = userEvent.setup();
    renderWithRouter();
    const toggle = await screen.findByRole("button", { name: "Show protected" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText("AGENTS.md")).not.toBeInTheDocument();
    await user.click(toggle);
    expect(screen.getByText("AGENTS.md")).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("Protected")).toBeInTheDocument();
    expect(screen.queryByText("No files in workspace")).not.toBeInTheDocument();
    await user.click(toggle);
    expect(screen.queryByText("AGENTS.md")).not.toBeInTheDocument();
    expect(api.getWorkspaceTree).toHaveBeenCalledTimes(1);
  });

  it("toggles protected children in an already expanded directory", async () => {
    vi.mocked(api.getWorkspaceTree)
      .mockResolvedValueOnce(rootNodes)
      .mockResolvedValueOnce([
        ...srcChildren,
        { name: "protected.json", path: "src/protected.json", type: "file", isCritical: true },
      ]);
    const user = userEvent.setup();
    renderWithRouter();
    await user.click(await screen.findByText("src"));
    await screen.findByText("index.ts");
    const toggle = screen.getByRole("button", { name: "Show protected" });
    await user.click(toggle);
    expect(screen.getByText("protected.json")).toBeInTheDocument();
    await user.click(toggle);
    expect(screen.queryByText("protected.json")).not.toBeInTheDocument();
    expect(screen.getByText("index.ts")).toBeInTheDocument();
  });

  it("keeps deletion disabled for visible protected files", async () => {
    vi.mocked(api.getWorkspaceTree).mockResolvedValue([
      { name: "AGENTS.md", path: "AGENTS.md", type: "file", isCritical: true },
    ]);
    const user = userEvent.setup();
    renderWithRouter();
    await user.click(await screen.findByRole("button", { name: "Show protected" }));
    expect(screen.getByRole("button", { name: "Delete AGENTS.md" })).toBeDisabled();
  });

  it("honors the current visibility after an in-flight refresh finishes", async () => {
    let finishRefresh!: (nodes: api.FileNode[]) => void;
    const protectedNodes: api.FileNode[] = [
      { name: "AGENTS.md", path: "AGENTS.md", type: "file", isCritical: true },
    ];
    vi.mocked(api.getWorkspaceTree)
      .mockResolvedValueOnce(protectedNodes)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishRefresh = resolve;
        }),
      );
    const user = userEvent.setup();
    renderWithRouter();
    const toggle = await screen.findByRole("button", { name: "Show protected" });
    await user.click(toggle);
    await user.click(screen.getByRole("button", { name: "Refresh files" }));
    await user.click(toggle);
    act(() => finishRefresh(protectedNodes));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Refresh files" })).toBeEnabled(),
    );
    expect(screen.queryByText("AGENTS.md")).not.toBeInTheDocument();
    await user.click(toggle);
    expect(screen.getByText("AGENTS.md")).toBeInTheDocument();
  });

  it("opens protected directories only while they are shown", async () => {
    vi.mocked(api.getWorkspaceTree)
      .mockResolvedValueOnce([
        { name: ".opencode", path: ".opencode", type: "directory", isCritical: true },
      ])
      .mockResolvedValueOnce([
        { name: "config.json", path: ".opencode/config.json", type: "file", isCritical: true },
      ]);
    const user = userEvent.setup();
    renderWithRouter();
    const toggle = await screen.findByRole("button", { name: "Show protected" });
    await user.click(toggle);
    await user.click(screen.getByText(".opencode"));
    expect(await screen.findByText("config.json")).toBeInTheDocument();
    await user.click(toggle);
    expect(screen.queryByText(".opencode")).not.toBeInTheDocument();
    expect(screen.queryByText("config.json")).not.toBeInTheDocument();
  });

  it("highlights a file node when it is clicked", async () => {
    vi.mocked(api.getWorkspaceTree).mockResolvedValueOnce(rootNodes);
    const user = userEvent.setup();

    renderWithRouter();

    const fileButton = await screen.findByRole("button", { name: /^README.md$/i });
    await user.click(fileButton);

    expect(fileButton.parentElement?.className).toContain("text-accent");
  });

  it("clicking a directory triggers a child getWorkspaceTree call", async () => {
    vi.mocked(api.getWorkspaceTree)
      .mockResolvedValueOnce(rootNodes)
      .mockResolvedValueOnce(srcChildren);
    const user = userEvent.setup();

    renderWithRouter();

    await user.click(getNodeButton(await screen.findByText("src")));

    await waitFor(() => {
      expect(api.getWorkspaceTree).toHaveBeenNthCalledWith(2, "agent-1", "src");
    });
    expect(await screen.findByText("index.ts")).toBeInTheDocument();
  });

  it("does not re-fetch when expanding the same directory a second time", async () => {
    vi.mocked(api.getWorkspaceTree)
      .mockResolvedValueOnce(rootNodes)
      .mockResolvedValueOnce(srcChildren);
    const user = userEvent.setup();

    renderWithRouter();

    const dirButton = getNodeButton(await screen.findByText("src"));
    await user.click(dirButton);
    await screen.findByText("index.ts");
    await user.click(dirButton);
    await user.click(dirButton);

    expect(api.getWorkspaceTree).toHaveBeenCalledTimes(2);
  });

  it("collapses a directory on second click", async () => {
    vi.mocked(api.getWorkspaceTree)
      .mockResolvedValueOnce(rootNodes)
      .mockResolvedValueOnce(srcChildren);
    const user = userEvent.setup();

    renderWithRouter();

    const dirButton = getNodeButton(await screen.findByText("src"));
    await user.click(dirButton);
    expect(await screen.findByText("index.ts")).toBeInTheDocument();

    await user.click(dirButton);

    await waitFor(() => {
      expect(screen.queryByText("index.ts")).not.toBeInTheDocument();
    });
  });

  it("routes the location button to the file manager reveal view", async () => {
    vi.mocked(api.getWorkspaceTree).mockResolvedValueOnce(rootNodes);
    const user = userEvent.setup();

    renderWithRouter();

    await user.click(await screen.findByRole("button", { name: "Show README.md in file manager" }));

    await waitFor(() => {
      expect(screen.getByTestId("location-probe")).toHaveTextContent(
        "/files?root=workspace&path=specialists%2Ftesting-agent&select=specialists%2Ftesting-agent%2FREADME.md",
      );
    });
  });

  it("opens a file in the quick editor from the secondary icon", async () => {
    vi.mocked(api.getWorkspaceTree).mockResolvedValueOnce(rootNodes);
    const onOpenFile = vi.fn();
    const user = userEvent.setup();

    renderWithRouter({ onOpenFile });

    await user.click(await screen.findByRole("button", { name: "Open README.md in quick editor" }));

    expect(onOpenFile).toHaveBeenCalledWith("README.md");
  });

  it("hides the quick editor action when no open handler is provided", async () => {
    vi.mocked(api.getWorkspaceTree).mockResolvedValueOnce(rootNodes);

    renderWithRouter();

    expect(await screen.findByText("README.md")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Open README.md in quick editor" }),
    ).not.toBeInTheDocument();
  });

  it("opens a file in the quick editor on double click", async () => {
    vi.mocked(api.getWorkspaceTree).mockResolvedValueOnce(rootNodes);
    const onOpenFile = vi.fn();
    const user = userEvent.setup();

    renderWithRouter({ onOpenFile });

    await user.dblClick(await screen.findByRole("button", { name: /^README.md$/i }));

    expect(onOpenFile).toHaveBeenCalledWith("README.md");
  });

  it("refreshes the visible tree after a workspace change event", async () => {
    vi.mocked(api.getWorkspaceTree)
      .mockResolvedValueOnce(rootNodes)
      .mockResolvedValueOnce([
        ...rootNodes,
        { name: "new-file.md", path: "new-file.md", type: "file" as const },
      ]);
    vi.mocked(api.connectWorkspaceEvents).mockImplementation(() => makeWorkspaceEvents());

    renderWithRouter();

    expect(await screen.findByText("README.md")).toBeInTheDocument();

    await waitFor(
      () => {
        expect(api.getWorkspaceTree).toHaveBeenCalledTimes(2);
      },
      { timeout: 1500 },
    );
    expect(await screen.findByText("new-file.md")).toBeInTheDocument();
  });

  it("refreshes the visible tree from the root action", async () => {
    vi.mocked(api.getWorkspaceTree)
      .mockResolvedValueOnce(rootNodes)
      .mockResolvedValueOnce([
        ...rootNodes,
        { name: "new-file.md", path: "new-file.md", type: "file" as const },
      ]);
    const user = userEvent.setup();

    renderWithRouter();

    expect(await screen.findByText("README.md")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Refresh files" }));

    expect(await screen.findByText("new-file.md")).toBeInTheDocument();
    expect(api.getWorkspaceTree).toHaveBeenCalledTimes(2);
  });

  it("disables the refresh action while the request is pending", async () => {
    let resolveRefresh: ((nodes: typeof rootNodes) => void) | undefined;
    vi.mocked(api.getWorkspaceTree)
      .mockResolvedValueOnce(rootNodes)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRefresh = resolve;
          }),
      );
    const user = userEvent.setup();

    renderWithRouter();

    const refreshAction = await screen.findByRole("button", { name: "Refresh files" });
    await user.click(refreshAction);

    const pendingAction = screen.getByRole("button", { name: "Refreshing files" });
    expect(pendingAction).toBeDisabled();
    expect(pendingAction).toHaveAttribute("aria-busy", "true");

    act(() => resolveRefresh?.(rootNodes));
    await waitFor(() => expect(refreshAction).toBeEnabled());
  });

  it("allows retrying after a refresh request fails", async () => {
    vi.mocked(api.getWorkspaceTree)
      .mockResolvedValueOnce(rootNodes)
      .mockRejectedValueOnce(new Error("Temporary refresh failure"))
      .mockResolvedValueOnce([
        ...rootNodes,
        { name: "new-file.md", path: "new-file.md", type: "file" as const },
      ]);
    const user = userEvent.setup();

    renderWithRouter();

    await user.click(await screen.findByRole("button", { name: "Refresh files" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Temporary refresh failure");

    await user.click(screen.getByRole("button", { name: "Refresh files" }));

    expect(await screen.findByText("new-file.md")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("creates a folder from the inline root action", async () => {
    vi.mocked(api.getWorkspaceTree)
      .mockResolvedValueOnce(rootNodes)
      .mockResolvedValueOnce(rootNodes);
    const user = userEvent.setup();

    renderWithRouter();

    await user.click(await screen.findByRole("button", { name: "Create folder" }));
    await user.type(screen.getByRole("textbox", { name: "New folder name" }), "new-folder");
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(api.createFileManagerEntry).toHaveBeenCalledWith({
        root: "workspace",
        parentPath: "specialists/testing-agent",
        name: "new-folder",
        type: "directory",
      });
    });
  });

  it("deletes a non-critical node from the row action", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.mocked(api.getWorkspaceTree)
      .mockResolvedValueOnce(rootNodes)
      .mockResolvedValueOnce(rootNodes);
    const user = userEvent.setup();

    renderWithRouter();

    await user.click(await screen.findByRole("button", { name: "Delete README.md" }));

    await waitFor(() => {
      expect(api.deleteFileManagerEntry).toHaveBeenCalledWith({
        root: "workspace",
        path: "specialists/testing-agent/README.md",
      });
    });
  });
});

function renderWithRouter(options?: {
  onOpenFile?: (path: string) => void;
  onAddArtifact?: (file: { name: string; path: string }) => Promise<void>;
}) {
  return render(
    <MemoryRouter initialEntries={["/chat/agent-1/conversation-1"]}>
      <Routes>
        <Route
          element={
            <>
              <WorkspaceFilesTab
                agentId="agent-1"
                agentSlug="testing-agent"
                onAddArtifact={options?.onAddArtifact}
                onOpenFile={options?.onOpenFile}
              />
              <LocationProbe />
            </>
          }
          path="*"
        />
      </Routes>
    </MemoryRouter>,
  );
}

function LocationProbe() {
  const location = useLocation();

  return <div data-testid="location-probe">{`${location.pathname}${location.search}`}</div>;
}

function getNodeButton(label: HTMLElement) {
  return label.closest("button") as HTMLButtonElement;
}

async function* makeWorkspaceEvents() {
  await Promise.resolve();
  yield { type: "workspace.changed" as const, properties: { version: 1 } };
}
