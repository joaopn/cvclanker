import * as api from "@client/api";
import { toast } from "@client/lib/toast";
import { createAppSettings } from "@shared/testing/factories";
import type { ChatMessage, ChatStreamEvent, ChatThread } from "@shared/types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type React from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatButton } from "./ChatButton";
import { ChatProvider } from "./ChatContext";
import { ChatPanel } from "./ChatPanel";

vi.mock("@client/api", async (importOriginal) => ({
  ApiClientError: (await importOriginal<typeof import("@client/api")>())
    .ApiClientError,
  listChatThreads: vi.fn(),
  createChatThread: vi.fn(),
  getChatMessages: vi.fn(),
  cancelChatTurn: vi.fn(),
  streamChatMessage: vi.fn(),
  getSettings: vi.fn(),
  updateSettings: vi.fn(),
}));

vi.mock("./ChatModelMenus", () => ({
  ChatModelMenus: ({ disabled }: { disabled: boolean }) => (
    <span data-testid="chat-model-menus" data-disabled={String(disabled)} />
  ),
}));

vi.mock("@client/lib/toast", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

// Radix menus cannot open in jsdom; this shim honours the controlled `open`
// prop, so the saved chats exist only while the menu is open.
vi.mock("@/components/ui/dropdown-menu", async () => {
  const react = await import("react");
  const MenuContext = react.createContext({
    open: false,
    setOpen: (_open: boolean) => {},
  });
  type ShellProps = {
    children?: React.ReactNode;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    onSelect?: (event: { preventDefault: () => void }) => void;
    disabled?: boolean;
    role?: string;
    "aria-checked"?: boolean;
  };
  return {
    DropdownMenu: ({ children, open, onOpenChange }: ShellProps) => (
      <MenuContext.Provider
        value={{
          open: open === true,
          setOpen: (next: boolean) => onOpenChange?.(next),
        }}
      >
        {children}
      </MenuContext.Provider>
    ),
    DropdownMenuTrigger: ({ children }: ShellProps) => {
      const menu = react.useContext(MenuContext);
      return react.cloneElement(
        children as React.ReactElement<{ onClick?: () => void }>,
        { onClick: () => menu.setOpen(!menu.open) },
      );
    },
    DropdownMenuContent: ({ children }: ShellProps) =>
      react.useContext(MenuContext).open ? (
        <div role="menu">{children}</div>
      ) : null,
    DropdownMenuItem: ({
      children,
      onSelect,
      disabled,
      ...itemProps
    }: ShellProps) => {
      const menu = react.useContext(MenuContext);
      return (
        <div
          role="menuitem"
          {...itemProps}
          aria-disabled={disabled}
          tabIndex={-1}
          onClick={() => {
            if (disabled) return;
            let prevented = false;
            onSelect?.({
              preventDefault: () => {
                prevented = true;
              },
            });
            if (!prevented) menu.setOpen(false);
          }}
          onKeyDown={() => {}}
        >
          {children}
        </div>
      );
    },
    DropdownMenuSeparator: () => <hr />,
  };
});

const thread = (overrides: Partial<ChatThread>): ChatThread => ({
  id: "thread-1",
  title: "A chat",
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-11-01T10:00:00.000Z",
  ...overrides,
});

const message = (overrides: Partial<ChatMessage>): ChatMessage => ({
  id: "message-1",
  threadId: "thread-1",
  role: "assistant",
  content: "",
  status: "complete",
  kind: "answer",
  createdAt: "2026-11-01T10:00:00.000Z",
  ...overrides,
});

function renderChat() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/jobs/ready"]}>
        <ChatProvider>
          <ChatButton />
          <ChatPanel />
        </ChatProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}

const panel = () => screen.queryByRole("complementary", { name: "Chat" });

// Starts a turn and hands back the stream's event callback; the stream stays
// open until `finish` is called.
async function startTurn(question: string) {
  let emit: ((event: ChatStreamEvent) => void) | undefined;
  let finish: () => void = () => {};
  vi.mocked(api.streamChatMessage).mockImplementation(
    (_threadId, _content, onEvent) => {
      emit = onEvent;
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    },
  );
  fireEvent.change(screen.getByPlaceholderText("Ask about your jobs..."), {
    target: { value: question },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(emit).toBeDefined());
  return {
    emit: (event: ChatStreamEvent) =>
      act(() => {
        emit?.(event);
      }),
    finish: async () => {
      await act(async () => {
        finish();
      });
    },
  };
}

describe("chat button and panel", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.mocked(toast.error).mockClear();
    vi.mocked(api.listChatThreads).mockReset().mockResolvedValue({
      threads: [],
    });
    vi.mocked(api.createChatThread)
      .mockReset()
      .mockResolvedValue({
        thread: thread({ id: "new-thread", title: null }),
      });
    vi.mocked(api.getChatMessages).mockReset().mockResolvedValue({
      messages: [],
    });
    vi.mocked(api.cancelChatTurn).mockReset().mockResolvedValue({
      cancelled: true,
    });
    vi.mocked(api.streamChatMessage).mockReset().mockResolvedValue(undefined);
    vi.mocked(api.getSettings)
      .mockReset()
      .mockResolvedValue(createAppSettings());
    vi.mocked(api.updateSettings)
      .mockReset()
      .mockResolvedValue(createAppSettings());
  });

  afterEach(() => {
    document.documentElement.style.removeProperty("--chat-panel-width");
  });

  it("opens and closes the panel from the Chat button, its only close control", () => {
    renderChat();
    expect(panel()).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Chat" }));
    expect(panel()).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Close chat" }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Chat" }));
    expect(panel()).not.toBeInTheDocument();
  });

  it("lists saved chats newest first when the chevron opens and loads the picked one", async () => {
    vi.mocked(api.listChatThreads).mockResolvedValue({
      threads: [
        thread({
          id: "older",
          title: "Older question",
          updatedAt: "2026-11-01T10:00:00.000Z",
        }),
        thread({
          id: "newer",
          title: "Newer question",
          updatedAt: "2026-11-20T10:00:00.000Z",
        }),
      ],
    });
    vi.mocked(api.getChatMessages).mockResolvedValue({
      messages: [
        message({
          id: "q",
          threadId: "newer",
          role: "user",
          content: "Newer question",
        }),
        message({
          id: "a",
          threadId: "newer",
          content: "Three jobs match.",
        }),
      ],
    });
    renderChat();
    expect(api.listChatThreads).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Saved chats" }));
    await waitFor(() =>
      expect(screen.getAllByRole("menuitem")).toHaveLength(3),
    );
    const labels = screen
      .getAllByRole("menuitem")
      .map((item) => item.textContent ?? "");
    expect(labels[0]).toContain("New chat");
    expect(labels[1]).toContain("Newer question");
    expect(labels[2]).toContain("Older question");

    fireEvent.click(screen.getAllByRole("menuitem")[1]);
    expect(panel()).toBeInTheDocument();
    expect(await screen.findByText("Three jobs match.")).toBeInTheDocument();
    expect(api.getChatMessages).toHaveBeenCalledWith("newer");
  });

  it("shows a status line per tool event and replaces the live lines with the answer", async () => {
    renderChat();
    fireEvent.click(screen.getByRole("button", { name: "Chat" }));
    const turn = await startTurn("Which jobs are at Acme?");
    expect(api.streamChatMessage).toHaveBeenCalledWith(
      "new-thread",
      "Which jobs are at Acme?",
      expect.any(Function),
      expect.any(AbortSignal),
    );
    expect(screen.getByText("Thinking…")).toBeInTheDocument();

    turn.emit({
      type: "tool",
      name: "search_jobs",
      arguments: { query: "Acme" },
      write: false,
      ok: true,
    });
    expect(screen.getByText("Searching jobs: Acme…")).toBeInTheDocument();
    expect(screen.queryByText("Thinking…")).not.toBeInTheDocument();

    turn.emit({
      type: "tool",
      name: "mark_applied",
      arguments: { id: "job-1" },
      write: true,
      ok: true,
      job: { title: "Data Engineer", employer: "Acme" },
    });
    expect(
      screen.getByText("Marking applied: Data Engineer @ Acme"),
    ).toBeInTheDocument();

    turn.emit({
      type: "tool",
      name: "get_job",
      arguments: { id: "gone" },
      write: false,
      ok: false,
      job: null,
    });
    expect(screen.getByText("Reading a job… (failed)")).toBeInTheDocument();

    turn.emit({
      type: "completed",
      message: message({
        id: "answer",
        threadId: "new-thread",
        content: "There are **two** jobs at Acme.",
      }),
    });
    expect(screen.queryByText("Searching jobs: Acme…")).not.toBeInTheDocument();
    expect(screen.getByText("two").tagName).toBe("STRONG");
    await turn.finish();
  });

  it("refreshes jobs after a successful write tool and not after a read", async () => {
    const client = renderChat();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const jobsChanged = vi.fn();
    window.addEventListener("cvclanker:jobs-changed", jobsChanged);
    try {
      fireEvent.click(screen.getByRole("button", { name: "Chat" }));
      const turn = await startTurn("Mark the Acme job applied");
      const jobsInvalidations = () =>
        invalidate.mock.calls.filter(
          ([filters]) =>
            JSON.stringify(filters?.queryKey) === JSON.stringify(["jobs"]),
        ).length;

      turn.emit({
        type: "tool",
        name: "get_job",
        arguments: { id: "job-1" },
        write: false,
        ok: true,
      });
      expect(jobsInvalidations()).toBe(0);
      expect(jobsChanged).not.toHaveBeenCalled();

      turn.emit({
        type: "tool",
        name: "mark_applied",
        arguments: { id: "job-1" },
        write: true,
        ok: true,
      });
      expect(jobsInvalidations()).toBe(1);
      expect(jobsChanged).toHaveBeenCalledTimes(1);
      await turn.finish();
    } finally {
      window.removeEventListener("cvclanker:jobs-changed", jobsChanged);
    }
  });

  it("keeps Can change jobs out of the panel and locks the menu's switch while answering", async () => {
    renderChat();
    fireEvent.click(screen.getByRole("button", { name: "Chat" }));
    const chatPanel = panel();
    if (!chatPanel) throw new Error("chat panel missing");
    expect(
      within(chatPanel).queryByText("Can change jobs"),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Saved chats" }));
    const toggle = screen.getByRole("menuitemcheckbox", {
      name: "Can change jobs",
    });
    await waitFor(() =>
      expect(toggle).not.toHaveAttribute("aria-disabled", "true"),
    );

    const turn = await startTurn("How many jobs have I applied to?");
    await waitFor(() =>
      expect(toggle).toHaveAttribute("aria-disabled", "true"),
    );
    fireEvent.click(toggle);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(api.updateSettings).not.toHaveBeenCalled();
    await turn.finish();
    expect(toggle).not.toHaveAttribute("aria-disabled", "true");
  });

  it("locks the model menus while an answer runs", async () => {
    renderChat();
    fireEvent.click(screen.getByRole("button", { name: "Chat" }));
    const menus = screen.getByTestId("chat-model-menus");
    expect(menus).toHaveAttribute("data-disabled", "false");

    const turn = await startTurn("Which jobs at Acme?");
    expect(screen.getByTestId("chat-model-menus")).toHaveAttribute(
      "data-disabled",
      "true",
    );
    await turn.finish();
    expect(screen.getByTestId("chat-model-menus")).toHaveAttribute(
      "data-disabled",
      "false",
    );
  });

  it("falls back to a new chat when the remembered chat is not found", async () => {
    window.localStorage.setItem("cvclanker:chat:open", "true");
    window.localStorage.setItem("cvclanker:chat:threadId", "stale");
    vi.mocked(api.getChatMessages).mockRejectedValue(
      new api.ApiClientError("Chat not found", {
        status: 404,
        code: "NOT_FOUND",
      }),
    );
    renderChat();
    await waitFor(() =>
      expect(api.getChatMessages).toHaveBeenCalledWith("stale"),
    );
    expect(
      await screen.findByText(/Ask about your jobs: which Ready jobs/),
    ).toBeInTheDocument();

    const turn = await startTurn("Hi");
    expect(api.createChatThread).toHaveBeenCalledTimes(1);
    expect(api.streamChatMessage).toHaveBeenCalledWith(
      "new-thread",
      "Hi",
      expect.any(Function),
      expect.any(AbortSignal),
    );
    expect(toast.error).not.toHaveBeenCalled();
    await turn.finish();
  });

  it("shows Stop only on the chat that is answering", async () => {
    vi.mocked(api.listChatThreads).mockResolvedValue({
      threads: [thread({ id: "other", title: "Other chat" })],
    });
    renderChat();
    fireEvent.click(screen.getByRole("button", { name: "Chat" }));
    const turn = await startTurn("Which jobs are at Acme?");
    expect(
      screen.getByRole("button", { name: "Stop generating" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Saved chats" }));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /Other chat/ }),
    );
    await waitFor(() =>
      expect(api.getChatMessages).toHaveBeenCalledWith("other"),
    );

    expect(
      screen.queryByRole("button", { name: "Stop generating" }),
    ).not.toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText("Ask about your jobs..."), {
      target: { value: "Another question" },
    });
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
    await turn.finish();
  });

  it("drops the loading state when New chat is picked during a load", async () => {
    vi.mocked(api.listChatThreads).mockResolvedValue({
      threads: [thread({ id: "slow", title: "Slow chat" })],
    });
    vi.mocked(api.getChatMessages).mockReturnValue(new Promise(() => {}));
    renderChat();

    fireEvent.click(screen.getByRole("button", { name: "Saved chats" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Slow chat/ }));
    expect(await screen.findByText("Loading chat…")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Saved chats" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /New chat/ }));

    expect(
      await screen.findByText(/Ask about your jobs: which Ready jobs/),
    ).toBeInTheDocument();
    expect(screen.queryByText("Loading chat…")).not.toBeInTheDocument();
  });

  describe("confirmations", () => {
    const question = message({
      id: "q",
      role: "user",
      content: "Summarise every Ready job",
    });
    const confirmation = message({
      id: "confirm",
      kind: "confirm",
      content: "This would read **24** jobs. Go on?",
    });
    const continueButton = () =>
      screen.getByRole("button", { name: "Continue" });
    const cancelButton = () => screen.getByRole("button", { name: "Cancel" });

    function openSavedChat(messages: ChatMessage[]) {
      window.localStorage.setItem("cvclanker:chat:open", "true");
      window.localStorage.setItem("cvclanker:chat:threadId", "thread-1");
      vi.mocked(api.getChatMessages).mockResolvedValue({ messages });
      renderChat();
    }

    it("shows a confirmation's text with Continue and Cancel", async () => {
      openSavedChat([question, confirmation]);
      expect((await screen.findByText("24")).tagName).toBe("STRONG");
      expect(screen.getByText(/This would read/)).toBeInTheDocument();
      expect(continueButton()).toBeEnabled();
      expect(cancelButton()).toBeEnabled();
    });

    it("sends Continue. as the next question and locks the buttons while it runs", async () => {
      openSavedChat([question, confirmation]);
      let finish: () => void = () => {};
      vi.mocked(api.streamChatMessage).mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      );
      fireEvent.click(await screen.findByRole("button", { name: "Continue" }));

      await waitFor(() =>
        expect(api.streamChatMessage).toHaveBeenCalledWith(
          "thread-1",
          "Continue.",
          expect.any(Function),
          expect.any(AbortSignal),
        ),
      );
      expect(screen.getByText("Continue.")).toBeInTheDocument();
      expect(continueButton()).toBeDisabled();
      expect(cancelButton()).toBeDisabled();
      await act(async () => {
        finish();
      });
    });

    it("sends nothing on Cancel and greys both buttons out", async () => {
      openSavedChat([question, confirmation]);
      fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));

      expect(continueButton()).toBeDisabled();
      expect(cancelButton()).toBeDisabled();
      expect(api.streamChatMessage).not.toHaveBeenCalled();
      expect(api.createChatThread).not.toHaveBeenCalled();
    });

    it("disables an older confirmation that later messages follow", async () => {
      openSavedChat([
        question,
        confirmation,
        message({ id: "q2", role: "user", content: "Continue." }),
        message({ id: "a2", content: "Here are the 24 jobs." }),
      ]);
      expect(
        await screen.findByText("Here are the 24 jobs."),
      ).toBeInTheDocument();
      expect(continueButton()).toBeDisabled();
      expect(cancelButton()).toBeDisabled();
    });

    it("disables the buttons while another chat is answering", async () => {
      vi.mocked(api.listChatThreads).mockResolvedValue({
        threads: [thread({ id: "thread-1", title: "Summarise" })],
      });
      vi.mocked(api.getChatMessages).mockResolvedValue({
        messages: [question, confirmation],
      });
      renderChat();
      fireEvent.click(screen.getByRole("button", { name: "Chat" }));
      const turn = await startTurn("Which jobs are at Acme?");

      fireEvent.click(screen.getByRole("button", { name: "Saved chats" }));
      fireEvent.click(
        await screen.findByRole("menuitem", { name: /Summarise/ }),
      );
      expect(
        await screen.findByRole("button", { name: "Continue" }),
      ).toBeDisabled();
      expect(cancelButton()).toBeDisabled();

      await turn.finish();
      expect(continueButton()).toBeEnabled();
      expect(cancelButton()).toBeEnabled();
    });

    it("disables the buttons while another chat's messages load", async () => {
      vi.mocked(api.listChatThreads).mockResolvedValue({
        threads: [thread({ id: "other", title: "Other chat" })],
      });
      openSavedChat([question, confirmation]);
      vi.mocked(api.getChatMessages).mockImplementation((id) =>
        id === "other"
          ? new Promise(() => {})
          : Promise.resolve({ messages: [question, confirmation] }),
      );
      expect(
        await screen.findByRole("button", { name: "Continue" }),
      ).toBeEnabled();

      fireEvent.click(screen.getByRole("button", { name: "Saved chats" }));
      fireEvent.click(
        await screen.findByRole("menuitem", { name: /Other chat/ }),
      );
      await waitFor(() =>
        expect(api.getChatMessages).toHaveBeenCalledWith("other"),
      );

      expect(continueButton()).toBeDisabled();
      expect(cancelButton()).toBeDisabled();
      fireEvent.click(continueButton());
      expect(api.streamChatMessage).not.toHaveBeenCalled();
    });

    it("shows no buttons under a normal answer", async () => {
      openSavedChat([
        question,
        message({ id: "a", content: "There are 24 Ready jobs." }),
      ]);
      expect(
        await screen.findByText("There are 24 Ready jobs."),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Continue" }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Cancel" }),
      ).not.toBeInTheDocument();
    });
  });

  it("keeps a key pressed in the panel away from window shortcuts", () => {
    renderChat();
    fireEvent.click(screen.getByRole("button", { name: "Chat" }));
    fireEvent.change(screen.getByPlaceholderText("Ask about your jobs..."), {
      target: { value: "How many jobs?" },
    });
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
    const onKeyDown = vi.fn();
    window.addEventListener("keydown", onKeyDown);
    try {
      fireEvent.keyDown(screen.getByRole("button", { name: "Send message" }), {
        key: "j",
      });
      expect(onKeyDown).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", onKeyDown);
    }
  });
});
