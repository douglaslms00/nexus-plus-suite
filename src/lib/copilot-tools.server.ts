import type { SupabaseClient } from "@supabase/supabase-js";
import type { ResponsesRequest } from "@lovable.dev/ai-gateway";
import { z } from "zod";
import type { Database, Json } from "@/integrations/supabase/types";
import { canChangeOwnedTask, canDeleteOwnedTask } from "@/lib/copilot-action-policy";

type Db = SupabaseClient<Database>;
type Module = "funcionarios" | "documentos" | "tarefas" | "materiais";
type Action = "view" | "edit" | "delete";
type ToolResult = Record<string, unknown>;
type MutationPlan = { summary: string; run: () => Promise<ToolResult> };

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();
const optionalDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional();
const optionalUuid = z.string().uuid().nullable().optional();
const limit = z.number().int().min(1).max(50).default(20);
const search = z.string().trim().max(80).optional();

export const copilotToolSchemas = {
  consultar_funcionarios: z.object({
    busca: search,
    ativo: z.boolean().optional(),
    limite: limit,
  }),
  consultar_documentos: z.object({
    busca: search,
    escopo: z.enum(["pessoal", "obra", "todos"]).default("todos"),
    limite: limit,
  }),
  consultar_tarefas: z.object({
    busca: search,
    status: z.enum(["pendente", "em_andamento", "concluida"]).optional(),
    prioridade: z.enum(["baixa", "media", "alta"]).optional(),
    limite: limit,
  }),
  consultar_estoque: z.object({
    busca: search,
    somente_baixo: z.boolean().default(false),
    limite: limit,
  }),
  salvar_funcionario: z.object({
    id: z.string().uuid().optional(),
    nome: text(160).optional(),
    cpf: optionalText(20),
    funcao: optionalText(120),
    setor: optionalText(120),
    email: z.string().email().max(200).nullable().optional(),
    telefone: optionalText(40),
    matricula: optionalText(60),
    endereco: optionalText(300),
    cidade: optionalText(120),
    data_admissao: optionalDate,
    ativo: z.boolean().optional(),
    obra_id: optionalUuid,
  }),
  excluir_funcionario: z.object({ id: z.string().uuid() }),
  salvar_tarefa: z.object({
    id: z.string().uuid().optional(),
    titulo: text(200).optional(),
    descricao: optionalText(3000),
    prioridade: z.enum(["baixa", "media", "alta"]).optional(),
    status: z.enum(["pendente", "em_andamento", "concluida"]).optional(),
    data_vencimento: optionalDate,
    obra_id: optionalUuid,
  }),
  excluir_tarefa: z.object({ id: z.string().uuid() }),
  salvar_material: z.object({
    id: z.string().uuid().optional(),
    nome: text(160).optional(),
    codigo: optionalText(80),
    unidade: text(20).optional(),
    descricao: optionalText(1000),
    estoque_minimo: z.number().min(0).optional(),
    preco_medio: z.number().min(0).nullable().optional(),
    ativo: z.boolean().optional(),
    obra_id: optionalUuid,
  }),
  registrar_movimento_estoque: z.object({
    material_id: z.string().uuid(),
    tipo: z.enum(["entrada", "saida"]),
    quantidade: z.number().positive().max(1_000_000),
    data: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    obra_id: optionalUuid,
    observacoes: optionalText(1000),
  }),
  excluir_material: z.object({ id: z.string().uuid() }),
  criar_pasta_documento: z.object({
    nome: text(160),
    escopo: z.enum(["pessoal", "obra"]),
    parent_id: optionalUuid,
    obra_id: optionalUuid,
  }),
  renomear_documento: z.object({ id: z.string().uuid(), nome: text(240) }),
  excluir_documento: z.object({ id: z.string().uuid() }),
} as const;

export type CopilotToolName = keyof typeof copilotToolSchemas;

const READ_TOOLS = new Set<CopilotToolName>([
  "consultar_funcionarios",
  "consultar_documentos",
  "consultar_tarefas",
  "consultar_estoque",
]);

const properties = {
  busca: { type: "string", description: "Nome ou termo procurado; omita para listar." },
  limite: { type: "integer", minimum: 1, maximum: 50, description: "Quantidade máxima de registros; use 20 por padrão." },
  id: { type: "string", format: "uuid", description: "ID exato obtido em uma consulta anterior. Para criar, omita." },
  obra_id: { type: ["string", "null"], format: "uuid" },
};

export const COPILOT_TOOL_DEFINITIONS: NonNullable<ResponsesRequest["tools"]> = [
  {
    type: "function", name: "consultar_funcionarios", strict: false,
    description: "Consulta funcionários visíveis ao usuário, com setor, função, obra e vencimentos.",
    parameters: { type: "object", properties: { busca: properties.busca, ativo: { type: "boolean" }, limite: properties.limite }, additionalProperties: false },
  },
  {
    type: "function", name: "consultar_documentos", strict: false,
    description: "Consulta apenas metadados de documentos autorizados; não lê o conteúdo dos arquivos.",
    parameters: { type: "object", properties: { busca: properties.busca, escopo: { type: "string", enum: ["pessoal", "obra", "todos"] }, limite: properties.limite }, additionalProperties: false },
  },
  {
    type: "function", name: "consultar_tarefas", strict: false,
    description: "Consulta tarefas visíveis ao usuário, com status, prioridade e vencimento.",
    parameters: { type: "object", properties: { busca: properties.busca, status: { type: "string", enum: ["pendente", "em_andamento", "concluida"] }, prioridade: { type: "string", enum: ["baixa", "media", "alta"] }, limite: properties.limite }, additionalProperties: false },
  },
  {
    type: "function", name: "consultar_estoque", strict: false,
    description: "Consulta materiais e saldos de estoque; pode listar somente itens abaixo do mínimo.",
    parameters: { type: "object", properties: { busca: properties.busca, somente_baixo: { type: "boolean" }, limite: properties.limite }, additionalProperties: false },
  },
  {
    type: "function", name: "salvar_funcionario", strict: false,
    description: "Prepara a criação ou edição de funcionário. Nunca executa sem confirmação do usuário.",
    parameters: { type: "object", properties: { id: properties.id, nome: { type: "string" }, cpf: { type: ["string", "null"] }, funcao: { type: ["string", "null"] }, setor: { type: ["string", "null"] }, email: { type: ["string", "null"], format: "email" }, telefone: { type: ["string", "null"] }, matricula: { type: ["string", "null"] }, endereco: { type: ["string", "null"] }, cidade: { type: ["string", "null"] }, data_admissao: { type: ["string", "null"], format: "date" }, ativo: { type: "boolean" }, obra_id: properties.obra_id }, additionalProperties: false },
  },
  {
    type: "function", name: "excluir_funcionario", strict: false,
    description: "Prepara a exclusão de um funcionário; exige ID consultado e confirmação.",
    parameters: { type: "object", properties: { id: { type: "string", format: "uuid" } }, required: ["id"], additionalProperties: false },
  },
  {
    type: "function", name: "salvar_tarefa", strict: false,
    description: "Prepara criar ou editar uma tarefa própria/autorizada, sem atribuí-la a outro usuário.",
    parameters: { type: "object", properties: { id: properties.id, titulo: { type: "string" }, descricao: { type: ["string", "null"] }, prioridade: { type: "string", enum: ["baixa", "media", "alta"] }, status: { type: "string", enum: ["pendente", "em_andamento", "concluida"] }, data_vencimento: { type: ["string", "null"], format: "date" }, obra_id: properties.obra_id }, additionalProperties: false },
  },
  {
    type: "function", name: "excluir_tarefa", strict: false,
    description: "Prepara excluir tarefa própria ou permitida; exige confirmação.",
    parameters: { type: "object", properties: { id: { type: "string", format: "uuid" } }, required: ["id"], additionalProperties: false },
  },
  {
    type: "function", name: "salvar_material", strict: false,
    description: "Prepara criar ou editar material. O saldo atual só muda pela ferramenta de movimentação.",
    parameters: { type: "object", properties: { id: properties.id, nome: { type: "string" }, codigo: { type: ["string", "null"] }, unidade: { type: "string" }, descricao: { type: ["string", "null"] }, estoque_minimo: { type: "number", minimum: 0 }, preco_medio: { type: ["number", "null"], minimum: 0 }, ativo: { type: "boolean" }, obra_id: properties.obra_id }, additionalProperties: false },
  },
  {
    type: "function", name: "registrar_movimento_estoque", strict: false,
    description: "Prepara uma entrada ou saída de estoque; o banco atualiza o saldo após a confirmação.",
    parameters: { type: "object", properties: { material_id: { type: "string", format: "uuid" }, tipo: { type: "string", enum: ["entrada", "saida"] }, quantidade: { type: "number", exclusiveMinimum: 0 }, data: { type: "string", format: "date" }, obra_id: properties.obra_id, observacoes: { type: ["string", "null"] } }, required: ["material_id", "tipo", "quantidade", "data"], additionalProperties: false },
  },
  {
    type: "function", name: "excluir_material", strict: false,
    description: "Prepara excluir um material; exige confirmação.",
    parameters: { type: "object", properties: { id: { type: "string", format: "uuid" } }, required: ["id"], additionalProperties: false },
  },
  {
    type: "function", name: "criar_pasta_documento", strict: false,
    description: "Prepara criar uma pasta pessoal ou de obra dentro das permissões.",
    parameters: { type: "object", properties: { nome: { type: "string" }, escopo: { type: "string", enum: ["pessoal", "obra"] }, parent_id: properties.obra_id, obra_id: properties.obra_id }, required: ["nome", "escopo"], additionalProperties: false },
  },
  {
    type: "function", name: "renomear_documento", strict: false,
    description: "Prepara renomear um documento pessoal ou de obra autorizado.",
    parameters: { type: "object", properties: { id: { type: "string", format: "uuid" }, nome: { type: "string" } }, required: ["id", "nome"], additionalProperties: false },
  },
  {
    type: "function", name: "excluir_documento", strict: false,
    description: "Prepara excluir um documento pessoal ou de obra autorizado; exige confirmação.",
    parameters: { type: "object", properties: { id: { type: "string", format: "uuid" } }, required: ["id"], additionalProperties: false },
  },
];

class ToolError extends Error {}

function cleanSearch(value: string | undefined): string | null {
  const cleaned = value?.replace(/[%_\\]/g, " ").replace(/\s+/g, " ").trim();
  return cleaned ? cleaned.slice(0, 80) : null;
}

async function hasModulePermission(db: Db, userId: string, module: Module, action: Action): Promise<boolean> {
  const { data, error } = await db.rpc("can_module", { _user_id: userId, _module: module, _action: action });
  if (error) throw new ToolError("Não foi possível validar sua permissão agora.");
  return data === true;
}

async function requireModule(db: Db, userId: string, module: Module, action: Action): Promise<void> {
  if (!(await hasModulePermission(db, userId, module, action))) {
    const actionLabel = action === "view" ? "consultar" : action === "edit" ? "alterar" : "excluir";
    throw new ToolError(`Seu perfil não permite ${actionLabel} este módulo.`);
  }
}

async function isManager(db: Db, userId: string): Promise<boolean> {
  const { data, error } = await db.rpc("is_admin_or_gestor", { _user_id: userId });
  if (error) throw new ToolError("Não foi possível validar seu perfil agora.");
  return data === true;
}

function required<T>(value: T | null | undefined, message: string): T {
  if (value === null || value === undefined || value === "") throw new ToolError(message);
  return value;
}

function withoutUndefined<T extends Record<string, unknown>>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as Partial<T>;
}

async function runReadTool(db: Db, userId: string, name: CopilotToolName, raw: unknown): Promise<ToolResult> {
  if (name === "consultar_funcionarios") {
    await requireModule(db, userId, "funcionarios", "view");
    const input = copilotToolSchemas.consultar_funcionarios.parse(raw);
    let query = db.from("funcionarios").select("id, nome, funcao, setor, matricula, ativo, data_admissao, endereco, cidade, obra_id, vencimento_aso, vencimento_treinamento, vencimento_ferias, vencimento_folga_campo, vencimento_experiencia").order("nome").limit(input.limite);
    const term = cleanSearch(input.busca);
    if (term) query = query.ilike("nome", `%${term}%`);
    if (input.ativo !== undefined) query = query.eq("ativo", input.ativo);
    const { data, error } = await query;
    if (error) throw new ToolError("Não foi possível consultar funcionários.");
    return { ok: true, modulo: "funcionarios", total_retornado: data.length, registros: data };
  }

  if (name === "consultar_documentos") {
    await requireModule(db, userId, "documentos", "view");
    const input = copilotToolSchemas.consultar_documentos.parse(raw);
    const manager = await isManager(db, userId);
    if (input.escopo === "obra" && !manager) throw new ToolError("Documentos de obra são visíveis apenas a gestores e administradores.");
    let query = db.from("documentos").select("id, nome, mime, tamanho, escopo, obra_id, pasta_id, user_id, created_at").order("created_at", { ascending: false }).limit(input.limite);
    if (input.escopo !== "todos") query = query.eq("escopo", input.escopo);
    if (input.escopo === "pessoal" || !manager) query = query.eq("user_id", userId);
    const term = cleanSearch(input.busca);
    if (term) query = query.ilike("nome", `%${term}%`);
    const { data, error } = await query;
    if (error) throw new ToolError("Não foi possível consultar documentos.");
    return { ok: true, modulo: "documentos", observacao: "Somente metadados; o conteúdo dos arquivos não foi lido.", total_retornado: data.length, registros: data };
  }

  if (name === "consultar_tarefas") {
    await requireModule(db, userId, "tarefas", "view");
    const input = copilotToolSchemas.consultar_tarefas.parse(raw);
    let query = db.from("tarefas").select("id, titulo, descricao, status, prioridade, concluida, data_vencimento, obra_id, responsavel_id, created_by, assigned_to, created_at").order("created_at", { ascending: false }).limit(input.limite);
    const term = cleanSearch(input.busca);
    if (term) query = query.ilike("titulo", `%${term}%`);
    if (input.status) query = query.eq("status", input.status);
    if (input.prioridade) query = query.eq("prioridade", input.prioridade);
    const { data, error } = await query;
    if (error) throw new ToolError("Não foi possível consultar tarefas.");
    return { ok: true, modulo: "tarefas", total_retornado: data.length, registros: data };
  }

  if (name === "consultar_estoque") {
    await requireModule(db, userId, "materiais", "view");
    const input = copilotToolSchemas.consultar_estoque.parse(raw);
    let query = db.from("materiais").select("id, nome, codigo, unidade, descricao, estoque_atual, estoque_minimo, preco_medio, ativo, obra_id").order("nome").limit(input.somente_baixo ? 200 : input.limite);
    const term = cleanSearch(input.busca);
    if (term) query = query.ilike("nome", `%${term}%`);
    const { data, error } = await query;
    if (error) throw new ToolError("Não foi possível consultar o estoque.");
    const filtered = input.somente_baixo
      ? data.filter((row) => Number(row.estoque_atual) < Number(row.estoque_minimo))
      : data;
    return { ok: true, modulo: "estoque", total_retornado: Math.min(filtered.length, input.limite), registros: filtered.slice(0, input.limite) };
  }

  throw new ToolError("Ferramenta de consulta desconhecida.");
}

async function buildMutationPlan(db: Db, userId: string, name: CopilotToolName, raw: unknown): Promise<MutationPlan> {
  if (name === "salvar_funcionario") {
    await requireModule(db, userId, "funcionarios", "edit");
    const input = copilotToolSchemas.salvar_funcionario.parse(raw);
    const fields = withoutUndefined({ nome: input.nome, cpf: input.cpf, funcao: input.funcao, setor: input.setor, email: input.email, telefone: input.telefone, matricula: input.matricula, endereco: input.endereco, cidade: input.cidade, data_admissao: input.data_admissao, ativo: input.ativo, obra_id: input.obra_id });
    if (!Object.keys(fields).length) throw new ToolError("Informe ao menos um campo do funcionário.");
    let employeeName = input.nome ?? "funcionário";
    if (input.id) {
      const { data, error } = await db.from("funcionarios").select("id, nome").eq("id", input.id).maybeSingle();
      if (error || !data) throw new ToolError("Funcionário não encontrado ou não visível ao seu perfil.");
      employeeName = data.nome;
    } else {
      required(input.nome, "Informe o nome para criar o funcionário.");
    }
    return {
      summary: `${input.id ? "Atualizar" : "Criar"} funcionário: ${employeeName}.`,
      run: async () => {
        const query = input.id
          ? db.from("funcionarios").update(fields).eq("id", input.id).select("id, nome").single()
          : db.from("funcionarios").insert({ ...fields, nome: required(input.nome, "Nome obrigatório."), ativo: input.ativo ?? true, created_by: userId }).select("id, nome").single();
        const { data, error } = await query;
        if (error) throw new ToolError("Não foi possível salvar o funcionário. Confira os dados e sua permissão.");
        return { registro: data };
      },
    };
  }

  if (name === "excluir_funcionario") {
    await requireModule(db, userId, "funcionarios", "delete");
    const input = copilotToolSchemas.excluir_funcionario.parse(raw);
    const { data, error } = await db.from("funcionarios").select("id, nome").eq("id", input.id).maybeSingle();
    if (error || !data) throw new ToolError("Funcionário não encontrado ou não visível ao seu perfil.");
    return {
      summary: `Excluir funcionário: ${data.nome}. Essa ação não pode ser desfeita.`,
      run: async () => {
        const { error: deleteError } = await db.from("funcionarios").delete().eq("id", input.id);
        if (deleteError) throw new ToolError("Não foi possível excluir o funcionário. Pode haver registros vinculados.");
        return { excluido: data.nome };
      },
    };
  }

  if (name === "salvar_tarefa") {
    await requireModule(db, userId, "tarefas", "view");
    const input = copilotToolSchemas.salvar_tarefa.parse(raw);
    let original: { id: string; titulo: string; created_by: string | null; responsavel_id: string | null; assigned_to: string | null; concluida_em: string | null } | null = null;
    if (input.id) {
      const { data, error } = await db.from("tarefas").select("id, titulo, created_by, responsavel_id, assigned_to, concluida_em").eq("id", input.id).maybeSingle();
      if (error || !data) throw new ToolError("Tarefa não encontrada ou não visível ao seu perfil.");
      original = data;
      const moduleAllowed = await hasModulePermission(db, userId, "tarefas", "edit");
      if (!canChangeOwnedTask({ moduleAllowed, ...data }, userId)) throw new ToolError("Você só pode alterar suas próprias tarefas.");
    } else {
      required(input.titulo, "Informe o título para criar a tarefa.");
    }
    const fields = withoutUndefined({ titulo: input.titulo, descricao: input.descricao, prioridade: input.prioridade, status: input.status, data_vencimento: input.data_vencimento, obra_id: input.obra_id });
    if (!Object.keys(fields).length) throw new ToolError("Informe ao menos um campo da tarefa.");
    return {
      summary: `${input.id ? "Atualizar" : "Criar"} tarefa: ${original?.titulo ?? input.titulo}.`,
      run: async () => {
        const status = input.status;
        const completion = status === undefined ? {} : { concluida: status === "concluida", concluida_em: status === "concluida" ? original?.concluida_em ?? new Date().toISOString() : null };
        const query = input.id
          ? db.from("tarefas").update({ ...fields, ...completion }).eq("id", input.id).select("id, titulo, status").single()
          : db.from("tarefas").insert({ ...fields, ...completion, titulo: required(input.titulo, "Título obrigatório."), prioridade: input.prioridade ?? "media", status: input.status ?? "pendente", concluida: input.status === "concluida", responsavel_id: userId, assigned_to: null, created_by: userId }).select("id, titulo, status").single();
        const { data, error } = await query;
        if (error) throw new ToolError("Não foi possível salvar a tarefa. Confira os dados e sua permissão.");
        return { registro: data };
      },
    };
  }

  if (name === "excluir_tarefa") {
    await requireModule(db, userId, "tarefas", "view");
    const input = copilotToolSchemas.excluir_tarefa.parse(raw);
    const { data, error } = await db.from("tarefas").select("id, titulo, created_by").eq("id", input.id).maybeSingle();
    if (error || !data) throw new ToolError("Tarefa não encontrada ou não visível ao seu perfil.");
    const moduleAllowed = await hasModulePermission(db, userId, "tarefas", "delete");
    if (!canDeleteOwnedTask({ moduleAllowed, ...data }, userId)) throw new ToolError("Você só pode excluir tarefas que criou.");
    return {
      summary: `Excluir tarefa: ${data.titulo}. Essa ação não pode ser desfeita.`,
      run: async () => {
        const { error: deleteError } = await db.from("tarefas").delete().eq("id", input.id);
        if (deleteError) throw new ToolError("Não foi possível excluir a tarefa.");
        return { excluido: data.titulo };
      },
    };
  }

  if (name === "salvar_material") {
    await requireModule(db, userId, "materiais", "edit");
    const input = copilotToolSchemas.salvar_material.parse(raw);
    const fields = withoutUndefined({ nome: input.nome, codigo: input.codigo, unidade: input.unidade, descricao: input.descricao, estoque_minimo: input.estoque_minimo, preco_medio: input.preco_medio, ativo: input.ativo, obra_id: input.obra_id });
    if (!Object.keys(fields).length) throw new ToolError("Informe ao menos um campo do material.");
    let materialName = input.nome ?? "material";
    if (input.id) {
      const { data, error } = await db.from("materiais").select("id, nome").eq("id", input.id).maybeSingle();
      if (error || !data) throw new ToolError("Material não encontrado ou não visível ao seu perfil.");
      materialName = data.nome;
    } else {
      required(input.nome, "Informe o nome para criar o material.");
    }
    return {
      summary: `${input.id ? "Atualizar" : "Criar"} material: ${materialName}.`,
      run: async () => {
        const query = input.id
          ? db.from("materiais").update(fields).eq("id", input.id).select("id, nome, estoque_atual").single()
          : db.from("materiais").insert({ ...fields, nome: required(input.nome, "Nome obrigatório."), unidade: input.unidade ?? "un", estoque_minimo: input.estoque_minimo ?? 0, estoque_atual: 0, ativo: input.ativo ?? true }).select("id, nome, estoque_atual").single();
        const { data, error } = await query;
        if (error) throw new ToolError("Não foi possível salvar o material. Confira os dados e sua permissão.");
        return { registro: data };
      },
    };
  }

  if (name === "registrar_movimento_estoque") {
    await requireModule(db, userId, "materiais", "edit");
    const input = copilotToolSchemas.registrar_movimento_estoque.parse(raw);
    const { data: material, error } = await db.from("materiais").select("id, nome, unidade").eq("id", input.material_id).maybeSingle();
    if (error || !material) throw new ToolError("Material não encontrado ou não visível ao seu perfil.");
    return {
      summary: `Registrar ${input.tipo} de ${input.quantidade} ${material.unidade} em ${material.nome}, com data ${input.data}.`,
      run: async () => {
        const { data, error: insertError } = await db.from("material_movimentos").insert({ material_id: input.material_id, tipo: input.tipo, quantidade: input.quantidade, data: input.data, obra_id: input.obra_id ?? null, observacoes: input.observacoes ?? null, created_by: userId }).select("id, tipo, quantidade, data").single();
        if (insertError) throw new ToolError("Não foi possível registrar a movimentação de estoque.");
        return { movimento: data, material: material.nome };
      },
    };
  }

  if (name === "excluir_material") {
    await requireModule(db, userId, "materiais", "delete");
    const input = copilotToolSchemas.excluir_material.parse(raw);
    const { data, error } = await db.from("materiais").select("id, nome").eq("id", input.id).maybeSingle();
    if (error || !data) throw new ToolError("Material não encontrado ou não visível ao seu perfil.");
    return {
      summary: `Excluir material: ${data.nome}. Essa ação não pode ser desfeita.`,
      run: async () => {
        const { error: deleteError } = await db.from("materiais").delete().eq("id", input.id);
        if (deleteError) throw new ToolError("Não foi possível excluir o material. Exclua ou transfira as movimentações vinculadas primeiro.");
        return { excluido: data.nome };
      },
    };
  }

  if (name === "criar_pasta_documento") {
    await requireModule(db, userId, "documentos", "view");
    const input = copilotToolSchemas.criar_pasta_documento.parse(raw);
    if (input.escopo === "obra") {
      if (!(await isManager(db, userId))) throw new ToolError("Apenas gestores e administradores podem criar pastas de obra.");
      await requireModule(db, userId, "documentos", "edit");
      required(input.obra_id, "Informe a obra da pasta.");
    }
    return {
      summary: `Criar pasta ${input.escopo === "obra" ? "de obra" : "pessoal"}: ${input.nome}.`,
      run: async () => {
        const { data, error: insertError } = await db.from("documento_pastas").insert({ nome: input.nome, escopo: input.escopo, parent_id: input.parent_id ?? null, obra_id: input.escopo === "obra" ? input.obra_id ?? null : null, user_id: input.escopo === "pessoal" ? userId : null, created_by: userId }).select("id, nome, escopo").single();
        if (insertError) throw new ToolError("Não foi possível criar a pasta. Confira a obra e a pasta de destino.");
        return { pasta: data };
      },
    };
  }

  if (name === "renomear_documento" || name === "excluir_documento") {
    await requireModule(db, userId, "documentos", "view");
    const input = copilotToolSchemas[name].parse(raw);
    const { data: document, error } = await db.from("documentos").select("id, nome, escopo, user_id, storage_path").eq("id", input.id).maybeSingle();
    if (error || !document) throw new ToolError("Documento não encontrado ou não visível ao seu perfil.");
    if (document.escopo === "obra") {
      if (!(await isManager(db, userId))) throw new ToolError("Apenas gestores e administradores podem alterar documentos de obra.");
      await requireModule(db, userId, "documentos", name === "excluir_documento" ? "delete" : "edit");
    } else if (document.user_id !== userId) {
      throw new ToolError("Você só pode alterar seus próprios documentos pessoais.");
    }
    if (name === "renomear_documento") {
      const rename = copilotToolSchemas.renomear_documento.parse(raw);
      return {
        summary: `Renomear documento de “${document.nome}” para “${rename.nome}”.`,
        run: async () => {
          const { data, error: updateError } = await db.from("documentos").update({ nome: rename.nome }).eq("id", rename.id).select("id, nome").single();
          if (updateError) throw new ToolError("Não foi possível renomear o documento.");
          return { documento: data };
        },
      };
    }
    return {
      summary: `Excluir documento: ${document.nome}. O arquivo será removido e essa ação não pode ser desfeita.`,
      run: async () => {
        const { error: storageError } = await db.storage.from("anexos").remove([document.storage_path]);
        if (storageError) throw new ToolError("Não foi possível remover o arquivo; nenhum registro foi excluído.");
        const { error: deleteError } = await db.from("documentos").delete().eq("id", input.id);
        if (deleteError) throw new ToolError("O arquivo foi removido, mas o registro não pôde ser excluído. Tente novamente pela tela Documentos.");
        return { excluido: document.nome };
      },
    };
  }

  throw new ToolError("Ferramenta de alteração desconhecida.");
}

function friendlyToolError(error: unknown): string {
  if (error instanceof ToolError) return error.message;
  if (error instanceof z.ZodError) return error.issues[0]?.message ?? "Os argumentos da ferramenta são inválidos.";
  console.error("copilot tool", error);
  return "Não foi possível concluir a operação agora.";
}

export async function runCopilotTool(
  db: Db,
  userId: string,
  threadId: string,
  name: string,
  rawArguments: unknown,
): Promise<ToolResult> {
  try {
    if (!(name in copilotToolSchemas)) return { ok: false, erro: "Ferramenta desconhecida." };
    const toolName = name as CopilotToolName;
    if (READ_TOOLS.has(toolName)) return await runReadTool(db, userId, toolName, rawArguments);

    const plan = await buildMutationPlan(db, userId, toolName, rawArguments);
    const { data: action, error } = await db.from("copilot_actions").insert({
      thread_id: threadId,
      user_id: userId,
      tool_name: toolName,
      arguments: rawArguments as Json,
      summary: plan.summary,
      status: "pending",
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    }).select("id, summary, expires_at").single();
    if (error) throw new ToolError("Não foi possível preparar a alteração para confirmação.");
    return { ok: true, pendente_confirmacao: true, action_id: action.id, resumo: action.summary, expira_em: action.expires_at, instrucao: "Nenhum dado foi alterado. Informe que o usuário precisa usar o botão Confirmar alteração exibido na conversa." };
  } catch (error) {
    return { ok: false, erro: friendlyToolError(error) };
  }
}

export async function applyCopilotAction(
  db: Db,
  userId: string,
  toolName: string,
  rawArguments: unknown,
): Promise<{ summary: string; result: ToolResult }> {
  if (!(toolName in copilotToolSchemas) || READ_TOOLS.has(toolName as CopilotToolName)) {
    throw new ToolError("Esta ação não pode ser executada.");
  }
  const plan = await buildMutationPlan(db, userId, toolName as CopilotToolName, rawArguments);
  const result = await plan.run();
  return { summary: plan.summary, result };
}

export function copilotToolErrorMessage(error: unknown): string {
  return friendlyToolError(error);
}
