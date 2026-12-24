import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { RuleDialog } from "./RuleDialog";
import { useRuleDialogStore } from "@/stores/ruleDialogStore";
import { useLabelStore } from "@/stores/labelStore";
import { useAccountStore } from "@/stores/accountStore";
import { insertFilter } from "@/services/db/filters";
import { runRuleOnInbox } from "@/services/filters/filterEngine";

vi.mock("@/services/db/filters", () => ({ insertFilter: vi.fn(async () => "r"), updateFilter: vi.fn() }));
vi.mock("@/services/filters/filterEngine", () => ({
  runRuleOnInbox: vi.fn(async () => 3),
  addressesIn: vi.fn(() => []),
}));

const source = {
  senderName: "Sam Lee", senderAddress: "sam@example.com", subject: "Access right",
  recipients: ["ann@example.com"],
};

describe("RuleDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAccountStore.setState({
      accounts: [{ id: "acc", email: "me@example.com", displayName: null, avatarUrl: null, isActive: true, provider: "pop3" }],
    });
    useLabelStore.setState({
      labels: [{ id: "work", accountId: "acc", name: "Work", type: "user", colorBg: null, colorFg: null, sortOrder: 0 }],
      loadLabels: vi.fn(async () => {}),
    });
  });

  const open = () => useRuleDialogStore.getState().open({ accountId: "acc", kind: "create", source });

  it("creates a rule from the message's sender", async () => {
    open();
    render(<RuleDialog />);
    const ok = screen.getByRole("button", { name: "OK" });
    expect(ok).toBeDisabled();

    fireEvent.click(screen.getByLabelText("From Sam Lee"));
    fireEvent.click(screen.getByLabelText("Move the item to a folder"));
    expect(ok).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Folder to move to"), { target: { value: "work" } });
    fireEvent.click(ok);

    await waitFor(() => expect(insertFilter).toHaveBeenCalledWith({
      accountId: "acc",
      name: "from these people or addresses: sam@example.com",
      criteria: { from: "sam@example.com" },
      actions: { moveTo: "work" },
      isEnabled: true,
    }));
    expect(runRuleOnInbox).not.toHaveBeenCalled();
  });

  it("keeps the choices in Advanced Options and refuses an empty condition", () => {
    open();
    render(<RuleDialog />);
    fireEvent.click(screen.getByLabelText("From Sam Lee"));
    fireEvent.click(screen.getByLabelText("Show an alert"));
    fireEvent.click(screen.getByRole("button", { name: "Advanced Options…" }));

    const finish = screen.getByRole("button", { name: "Finish" });
    expect(finish).toBeEnabled();
    fireEvent.click(screen.getByLabelText("with these words in the body"));
    expect(finish).toBeDisabled();
  });

  it("moves the sender's mail that is already here for Always Move", async () => {
    useRuleDialogStore.getState().open({
      accountId: "acc", kind: "move", field: "from", value: "sam@example.com", label: "Sam Lee",
    });
    render(<RuleDialog />);
    fireEvent.change(screen.getByLabelText("Folder to move to"), { target: { value: "work" } });
    fireEvent.click(screen.getByRole("button", { name: "OK" }));

    expect(await screen.findByRole("status")).toHaveTextContent("3 conversations");
    expect(runRuleOnInbox).toHaveBeenCalledWith("acc", { from: "sam@example.com" }, { moveTo: "work" });
  });
});
