export type CopilotActionState = {
  user_id: string;
  status: string;
  expires_at: string;
};

export function canResolveCopilotAction(
  action: CopilotActionState,
  userId: string,
  now: Date,
): boolean {
  return (
    action.user_id === userId &&
    action.status === "pending" &&
    Number.isFinite(Date.parse(action.expires_at)) &&
    Date.parse(action.expires_at) > now.getTime()
  );
}

export function canChangeOwnedTask(
  input: {
    moduleAllowed: boolean;
    created_by: string | null;
    responsavel_id: string | null;
    assigned_to: string | null;
  },
  userId: string,
): boolean {
  return (
    input.moduleAllowed ||
    input.created_by === userId ||
    input.responsavel_id === userId ||
    input.assigned_to === userId
  );
}

export function canDeleteOwnedTask(
  input: { moduleAllowed: boolean; created_by: string | null },
  userId: string,
): boolean {
  return input.moduleAllowed || input.created_by === userId;
}
