import type { SupabaseClient } from "@supabase/supabase-js";
import type { ResponsesRequest } from "@lovable.dev/ai-gateway";
import { z } from "zod";
import type { Database, Json } from "@/integrations/supabase/types";

type Db = SupabaseClient<Database>;
type TrainingToolName = "cadastrar_treinamento_funcionario" | "atualizar_vencimento_treinamento" | "atualizar_vencimento_aso";
type ToolResult = Record<string, unknown>;

const dateOrNull = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();
const trainingSchemas = {
  cadastrar_treinamento_funcionario: z.object({
    funcionario_id: z.string().uuid(),
    nome: z.string().trim().min(1).max(200),
    data_realizacao: dateOrNull.optional(),
    data_validade: dateOrNull.optional(),
  }),
  atualizar_vencimento_treinamento: z.object({
    id: z.string().uuid(),
    data_validade: dateOrNull,
  }),
  atualizar_vencimento_aso: z.object({
    funcionario_id: z.string().uuid(),
    vencimento_aso: dateOrNull,
  }),
} as const;

export const COPILOT_TRAINING_TOOL_DEFINITIONS: NonNullable<ResponsesRequest["tools"]> = [
  {
    type: "function",
    name: "cadastrar_treinamento_funcionario",
    strict: false,
    description: "Prepara o cadastro de um treinamento realizado por um funcionário. Informe o ID do funcionário obtido em consultar_funcionarios, nome do treinamento e, se souber, datas de realização e validade. Requer confirmação antes de salvar.",
    parameters: {
      type: "object",
      properties: {
        funcionario_id: { type: "string", format: "uuid", description: "ID do funcionário obtido em consultar_funcionarios." },
        nome: { type: "string", description: "Nome do treinamento, por exemplo NR-35." },
        data_realizacao: { type: ["string", "null"], format: "date" },
        data_validade: { type: ["string", "null"], format: "date" },
      },
      required: ["funcionario_id", "nome"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "atualizar_vencimento_treinamento",
    strict: false,
    description: "Prepara a alteração ou remoção da data de validade de um treinamento cadastrado. Use o ID do treinamento retornado pela consulta de funcionários/treinamentos e solicite confirmação antes de salvar.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", format: "uuid", description: "ID do treinamento cadastrado." },
        data_validade: { type: ["string", "null"], format: "date", description: "Nova data de validade YYYY-MM-DD, ou null para limpar." },
      },
      required: ["id", "data_validade"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "atualizar_vencimento_aso",
    strict: false,
    description: "Prepara a alteração ou remoção do vencimento do ASO de um funcionário. Use o ID obtido em consultar_funcionarios e solicite confirmação antes de salvar.",
    parameters: {
      type: "object",
      properties: {
        funcionario_id: { type: "string", format: "uuid", description: "ID do funcionário obtido em consultar_funcionarios." },
        vencimento_aso: { type: ["string", "null"], format: "date", description: "Nova data de vencimento YYYY-MM-DD, ou null para limpar." },
      },
      required: ["funcionario_id", "vencimento_aso"],
      additionalProperties: false,
    },
  },
];

export function isCopilotTrainingTool(name: string): name is TrainingToolName {
  return Object.prototype.hasOwnProperty.call(trainingSchemas, name);
}

async function requireEmployeeEdit(db: Db, userId: string): Promise<void> {
  const { data, error } = await db.rpc("can_module", {
    _user_id: userId,
    _module: "funcionarios",
    _action: "edit",
  });
  if (error) throw new Error("Não foi possível validar sua permissão para alterar funcionários.");
  if (data !== true) throw new Error("Seu perfil não permite alterar os dados de funcionários.");
}

function parseInput(name: TrainingToolName, rawArguments: unknown) {
  return trainingSchemas[name].parse(rawArguments);
}

async function getEmployee(db: Db, id: string) {
  const { data, error } = await db.from("funcionarios").select("id, nome").eq("id", id).maybeSingle();
  if (error || !data) throw new Error("Funcionário não encontrado ou não visível ao seu perfil.");
  return data;
}

export async function prepareCopilotTrainingTool(
  db: Db,
  userId: string,
  threadId: string,
  name: TrainingToolName,
  rawArguments: unknown,
): Promise<ToolResult> {
  await requireEmployeeEdit(db, userId);
  const input = parseInput(name, rawArguments);
  let summary: string;

  if (name === "cadastrar_treinamento_funcionario") {
    const employee = await getEmployee(db, input.funcionario_id);
    summary = `Cadastrar treinamento “${input.nome}” para ${employee.nome}${input.data_validade ? ` (validade até ${input.data_validade})` : ""}.`;
  } else if (name === "atualizar_vencimento_treinamento") {
    const { data: training, error } = await (db as any).from("funcionario_treinamentos")
      .select("id, nome, funcionario_id").eq("id", input.id).maybeSingle();
    if (error || !training) throw new Error("Treinamento não encontrado ou não visível ao seu perfil.");
    const employee = await getEmployee(db, training.funcionario_id);
    summary = `Atualizar a validade do treinamento “${training.nome}” de ${employee.nome} para ${input.data_validade ?? "sem vencimento"}.`;
  } else {
    const employee = await getEmployee(db, input.funcionario_id);
    summary = `Atualizar o vencimento do ASO de ${employee.nome} para ${input.vencimento_aso ?? "sem vencimento"}.`;
  }

  const { data: action, error } = await db.from("copilot_actions").insert({
    thread_id: threadId,
    user_id: userId,
    tool_name: name,
    arguments: rawArguments as Json,
    summary,
    status: "pending",
    expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  }).select("id, summary, expires_at").single();
  if (error || !action) throw new Error("Não foi possível preparar a alteração para confirmação.");
  return {
    ok: true,
    pendente_confirmacao: true,
    action_id: action.id,
    resumo: action.summary,
    expira_em: action.expires_at,
    instrucao: "Nenhum dado foi alterado. Informe ao usuário que precisa confirmar a alteração no cartão exibido na conversa.",
  };
}

export async function applyCopilotTrainingAction(
  db: Db,
  userId: string,
  name: string,
  rawArguments: unknown,
): Promise<{ summary: string; result: ToolResult }> {
  if (!isCopilotTrainingTool(name)) throw new Error("Ferramenta de treinamento desconhecida.");
  await requireEmployeeEdit(db, userId);
  const input = parseInput(name, rawArguments);

  if (name === "cadastrar_treinamento_funcionario") {
    const employee = await getEmployee(db, input.funcionario_id);
    const { data, error } = await (db as any).from("funcionario_treinamentos").insert({
      funcionario_id: input.funcionario_id,
      nome: input.nome,
      data_realizacao: input.data_realizacao ?? null,
      data_validade: input.data_validade ?? null,
      created_by: userId,
    }).select("id, funcionario_id, nome, data_realizacao, data_validade").single();
    if (error) throw new Error("Não foi possível cadastrar o treinamento. Confira sua permissão e os dados.");
    return { summary: `Treinamento “${input.nome}” cadastrado para ${employee.nome}.`, result: { treinamento: data } };
  }

  if (name === "atualizar_vencimento_treinamento") {
    const { data: training, error: lookupError } = await (db as any).from("funcionario_treinamentos")
      .select("id, nome, funcionario_id").eq("id", input.id).maybeSingle();
    if (lookupError || !training) throw new Error("Treinamento não encontrado ou não visível ao seu perfil.");
    const employee = await getEmployee(db, training.funcionario_id);
    const { data, error } = await (db as any).from("funcionario_treinamentos")
      .update({ data_validade: input.data_validade })
      .eq("id", input.id).eq("funcionario_id", training.funcionario_id)
      .select("id, funcionario_id, nome, data_realizacao, data_validade").single();
    if (error) throw new Error("Não foi possível atualizar a validade do treinamento.");
    return { summary: `Validade do treinamento “${training.nome}” de ${employee.nome} atualizada para ${input.data_validade ?? "sem vencimento"}.`, result: { treinamento: data } };
  }

  const employee = await getEmployee(db, input.funcionario_id);
  const { data, error } = await db.from("funcionarios")
    .update({ vencimento_aso: input.vencimento_aso })
    .eq("id", input.funcionario_id)
    .select("id, nome, vencimento_aso").single();
  if (error) throw new Error("Não foi possível atualizar o vencimento do ASO.");
  return { summary: `Vencimento do ASO de ${employee.nome} atualizado para ${input.vencimento_aso ?? "sem vencimento"}.`, result: { funcionario: data } };
}
