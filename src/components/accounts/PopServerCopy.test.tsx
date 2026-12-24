import { fireEvent, render, screen } from "@testing-library/react";
import { getAccount, setPopAccount } from "@/services/db/accounts";
import { PopServerSettings } from "./PopServerCopy";
import { SyncStatusBar } from "../ui/SyncStatusBar";

vi.mock("@/services/db/accounts", () => ({ getAccount: vi.fn(), setPopAccount: vi.fn() }));

const box = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });

describe("POP server settings", () => {
  beforeEach(() => {
    vi.mocked(setPopAccount).mockClear();
    vi.mocked(getAccount).mockResolvedValue({
      imap_host: "pop.example.com",
      pop_delete_after_days: null,
      pop_delete_on_remove: 0,
    } as never);
  });

  it("saves what is chosen, only when asked to", async () => {
    render(<PopServerSettings accountId="a" />);
    await screen.findByText("Leave a copy of messages on the server");

    fireEvent.click(box("Remove from server after"));
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "90" } });
    fireEvent.click(box("Remove from server when deleted from Trash"));
    expect(setPopAccount).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("Save server settings"));
    expect(setPopAccount).toHaveBeenCalledWith("a", 90, true);
  });

  it("warns before mail is no longer kept on the server", async () => {
    render(<PopServerSettings accountId="a" />);
    await screen.findByText("Leave a copy of messages on the server");

    fireEvent.click(box("Leave a copy of messages on the server"));

    expect(screen.getByText(/including mail downloaded before/)).toBeInTheDocument();
    expect(box("Remove from server after")).toBeDisabled();
  });
});

describe("the sync status bar", () => {
  it("shows how far a download has got", () => {
    render(<SyncStatusBar status={{ message: "downloading 30 of 120 messages", current: 30, total: 120 }} />);

    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "25");
    expect(screen.getByRole("status")).toHaveTextContent("downloading 30 of 120 messages (25%)");
  });

  it("has no bar when there is nothing to count", () => {
    render(<SyncStatusBar status={{ message: "checking for mail..." }} />);

    expect(screen.queryByRole("progressbar")).toBeNull();
  });
});
