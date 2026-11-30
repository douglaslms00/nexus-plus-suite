import { describe, expect, it } from "vitest";
import {
  canChangeOwnedTask,
  canDeleteOwnedTask,
  canResolveCopilotAction,
} from "@/lib/copilot-action-policy";

const NOW = new Date("2026-11-30T12:00:00.000Z");
const ACTION = {
  user_id: "user-1",
  status: "pending",
  expires_at: "2026-11-30T13:00:00.000Z",
};

describe("confirmação de ações do Copilot", () => {
  it("só permite confirmar uma ação pendente, válida e do próprio usuário", () => {
    expect(canResolveCopilotAction(ACTION, "user-1", NOW)).toBe(true);
    expect(canResolveCopilotAction(ACTION, "user-2", NOW)).toBe(false);
    expect(canResolveCopilotAction({ ...ACTION, status: "confirmed" }, "user-1", NOW)).toBe(false);
  });

  it("não permite confirmar depois do vencimento", () => {
    expect(
      canResolveCopilotAction(ACTION, "user-1", new Date("2026-11-30T13:00:00.000Z")),
    ).toBe(false);
  });
});

describe("permissões de tarefas", () => {
  it("permite ao dono alterar a própria tarefa mesmo sem permissão geral de edição", () => {
    expect(
      canChangeOwnedTask(
        { moduleAllowed: false, created_by: "user-1", responsavel_id: null, assigned_to: null },
        "user-1",
      ),
    ).toBe(true);
  });

  it("não permite alterar tarefa de outra pessoa sem permissão geral", () => {
    expect(
      canChangeOwnedTask(
        { moduleAllowed: false, created_by: "user-2", responsavel_id: "user-2", assigned_to: null },
        "user-1",
      ),
    ).toBe(false);
  });

  it("exige permissão de exclusão ou autoria para excluir", () => {
    expect(canDeleteOwnedTask({ moduleAllowed: false, created_by: "user-1" }, "user-1")).toBe(true);
    expect(canDeleteOwnedTask({ moduleAllowed: false, created_by: "user-2" }, "user-1")).toBe(false);
    expect(canDeleteOwnedTask({ moduleAllowed: true, created_by: "user-2" }, "user-1")).toBe(true);
  });
});
