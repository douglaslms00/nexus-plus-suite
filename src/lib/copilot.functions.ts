import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { ResponsesInputItem } from "@lovable.dev/ai-gateway";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { buildGestaoProAssistantPrompt } from "@/lib/gestaopro-assistant-prompt";
import { getCopilotAccessContext } from "@/lib/copilot-permissions.server";
import {
  applyCopilotAction,
  COPILOT_TOOL_DEFINITIONS,
  copilotToolErrorMessage,
  runCopilotTool,
} from "@/lib/copilot-tools.server";
import { canResolveCopilotAction } from "@/lib/copilot-action-policy";
import type { Json } from "@/integrations/supabase/types";

type StoredMessage = { role: "user" | "assistant"; parts: { type: "text"; text: string }[] };
type CopilotAttachment = { filename: string; mediaType: string; dataUrl: string };
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

function storedMessage(role: "user" | "assistant", text: string): StoredMessage {
  return { role, parts: [{ type: "text", text }] };
}

function normalizedAttachmentType(file: CopilotAttachment): "image" | "pdf" | "text" {
  const extension = file.filename.split(".").pop()?.toLowerCase();
  if (file.mediaType.startsWith("image/") && ["jpg", "jpeg", "png", "gif", "webp", "avif", "heic", "heif"].includes(extension ?? "")) return "image";
  if (extension === "pdf" && file.mediaType === "application/pdf") return "pdf";
  if (extension === "txt" && ["text/plain", "application/octet-stream"].includes(file.mediaType)) return "text";
  if (extension === "csv" && ["text/csv", "application/csv", "application/vnd.ms-excel", "text/plain", "application/octet-stream"].includes(file.mediaType)) return "text";
  throw new Error("Envie imagem, PDF, TXT ou CSV válido.");
}

function attachmentPayload(file: CopilotAttachment): string {
  const match = /^data:[^;,]+;base64,([A-Za-z0-9+/]*={0,2})$/.exec(file.dataUrl);
  if (!match) throw new Error("Não foi possível ler um dos anexos. Selecione-o novamente.");
  const payload = match[1];
  if (!payload) throw new Error("Um dos anexos está vazio.");
  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  const size = Math.floor((payload.length * 3) / 4) - padding;
  if (size > MAX_ATTACHMENT_BYTES) throw new Error("Cada anexo pode ter até 5 MB.");
  return payload;
}

async function saveAssistantMessage(
  supabase: Parameters<typeof applyCopilotAction>[0],
  threadId: string,
  userId: string,
  text: string,
): Promise<void> {
  const { error } = await supabase.from("copilot_messages").insert({
    thread_id: threadId,
    user_id: userId,
    ui_message: storedMessage("assistant", text) as unknown as Json,
  });
  if (error) throw new Error("A resposta foi gerada, mas não foi possível salvá-la.");
}

/** Envia uma mensagem numa conversa do próprio usuário, executa consultas e prepara ações. */
export const askCopilot = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({
      threadId: z.string().uuid(),
      text: z.string().trim().max(4000),
      files: z.array(z.object({
        filename: z.string().min(1).max(200),
        mediaType: z.string().max(120),
        dataUrl: z.string().startsWith("data:").max(8_000_000),
      })).max(4).default([]),
    }).refine((v) => v.text.length > 0 || v.files.length > 0, "Escreva uma mensagem ou anexe um arquivo.").parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    // Validate file names, MIME types and decoded byte sizes before persisting any message.
    const attachmentTypes = data.files.map((file) => {
      normalizedAttachmentType(file);
      attachmentPayload(file);
      return normalizedAttachmentType(file);
    });
    const { data: thread, error: threadError } = await supabase
      .from("copilot_threads").select("id,title,user_id")
      .eq("id", data.threadId).eq("user_id", userId).maybeSingle();
    if (threadError || !thread) throw new Error("Conversa não encontrada.");

    const [{ data: profile, error: profileError }, access] = await Promise.all([
      supabase.from("profiles").select("nome").eq("id", userId).maybeSingle(),
      getCopilotAccessContext(supabase, userId),
    ]);
    if (profileError) throw new Error("Não foi possível carregar o perfil do usuário.");
    const userName = String(profile?.nome ?? "Usuário autenticado").slice(0, 100);

    const { error: insertError } = await supabase.from("copilot_messages").insert({
      thread_id: thread.id,
      user_id: userId,
      ui_message: storedMessage("user", [
        data.text || "Analise o(s) anexo(s).",
        ...data.files.map((f) => `📎 ${f.filename}`),
      ].join("\n")) as unknown as Json,
    });
    if (insertError) throw new Error("Não foi possível salvar sua mensagem.");

    const { data: rows, error: historyError } = await supabase
      .from("copilot_messages").select("ui_message").eq("thread_id", thread.id)
      .order("created_at", { ascending: false }).limit(12);
    if (historyError) throw new Error("Não foi possível carregar o histórico da conversa.");
    const history = (rows ?? []).reverse()
      .map((row) => row.ui_message as unknown as StoredMessage)
      .map((message) => ({ role: message.role, content: message.parts.map((part) => part.text).join("") }));

    const instructions = buildGestaoProAssistantPrompt({
      userName,
      roleLabel: access.roleLabel,
      permissions: access.permissions,
      currentDate: new Date().toISOString().slice(0, 10),
    });
    const input: ResponsesInputItem[] = history.map((message) =>
      message.role === "user"
        ? { role: "user", content: message.content }
        : { role: "assistant", content: [{ type: "output_text", text: message.content, annotations: [] }] },
    );

    // Os bytes dos anexos são usados somente nesta chamada; o histórico guarda apenas os nomes.
    const last = input[input.length - 1];
    if (data.files.length && last && "role" in last && last.role === "user") {
      const content: Extract<ResponsesInputItem, { role: "user" }>['content'] extends infer C ? C extends readonly unknown[] ? unknown[] : never : never = [
        { type: "input_text", text: data.text || "Analise o(s) anexo(s) e resuma as informações relevantes." },
      ];
      data.files.forEach((file, index) => {
        const kind = attachmentTypes[index];
        if (kind === "image") {
          content.push({ type: "input_image", image_url: file.dataUrl, detail: "auto" });
        } else if (kind === "pdf") {
          content.push({ type: "input_file", file_data: file.dataUrl, filename: file.filename });
        } else {
          const payload = attachmentPayload(file);
          const text = Buffer.from(payload, "base64").toString("utf8");
          content.push({ type: "input_text", text: `Conteúdo do arquivo ${file.filename}:\n${text}` });
        }
      });
      input[input.length - 1] = { role: "user", content } as ResponsesInputItem;
    }

    const { generateResponse, GatewayError, PaymentRequiredError, RateLimitError } = await import("@lovable.dev/ai-gateway");
    let answer = "";
    let preparedActions = 0;
    try {
      for (let round = 0; round < 5; round += 1) {
        const response = await generateResponse({
          model: "openai/gpt-6-astra",
          instructions,
          input,
          tools: COPILOT_TOOL_DEFINITIONS,
          tool_choice: "auto",
          max_tool_calls: 4,
        });
        const calls = response.output.filter((item) => item.type === "function_call");
        answer = response.output.flatMap((item) =>
          item.type === "message"
            ? item.content.filter((part) => part.type === "output_text").map((part) => part.text)
            : [],
        ).join("").trim();
        if (!calls.length) break;

        for (const call of calls) {
          let args: unknown = {};
          try {
            args = JSON.parse(call.arguments) as unknown;
          } catch {
            args = {};
          }
          const result = await runCopilotTool(supabase, userId, thread.id, call.name, args);
          if (result.pendente_confirmacao === true) preparedActions += 1;
          input.push({
            type: "function_call",
            call_id: call.call_id,
            name: call.name,
            arguments: call.arguments,
          });
          input.push({ type: "function_call_output", call_id: call.call_id, output: JSON.stringify(result) });
        }
      }
    } catch (error) {
      if (error instanceof RateLimitError) throw new Error("Muitas mensagens. Tente novamente em instantes.");
      if (error instanceof PaymentRequiredError) throw new Error("Créditos de IA esgotados no workspace.");
      if (error instanceof GatewayError) console.error("copilot gateway", error.code, error.ids);
      throw new Error("Não foi possível responder agora. Tente novamente.");
    }

    if (!answer) {
      answer = preparedActions
        ? "A alteração foi preparada. Revise o cartão na conversa e clique em “Confirmar alteração”; nada foi salvo ainda."
        : "Não consegui concluir a solicitação. Reformule a pergunta ou informe mais detalhes.";
    }
    await saveAssistantMessage(supabase, thread.id, userId, answer);
    await supabase.from("copilot_threads").update({
      updated_at: new Date().toISOString(),
      ...(thread.title === "Nova conversa" ? { title: (data.text || `Anexo: ${data.files[0]?.filename ?? "arquivo"}`).slice(0, 60) } : {}),
    }).eq("id", thread.id);
    return { ok: true, preparedActions };
  });

/** Confirma ou cancela uma ação pendente. Permissões são recalculadas antes da escrita. */
export const resolveCopilotAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ actionId: z.string().uuid(), decision: z.enum(["confirm", "cancel"]) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: action, error } = await supabase.from("copilot_actions")
      .select("id, thread_id, user_id, tool_name, arguments, summary, status, expires_at")
      .eq("id", data.actionId).eq("user_id", userId).maybeSingle();
    if (error || !action) throw new Error("Alteração pendente não encontrada.");
    if (!canResolveCopilotAction(action, userId, new Date())) {
      throw new Error("Esta alteração já foi processada ou expirou.");
    }
    const { data: thread, error: threadError } = await supabase.from("copilot_threads")
      .select("id").eq("id", action.thread_id).eq("user_id", userId).maybeSingle();
    if (threadError || !thread) throw new Error("Conversa não encontrada.");

    if (data.decision === "cancel") {
      const { data: cancelled, error: cancelError } = await supabase.from("copilot_actions")
        .update({ status: "cancelled", result: { cancelada: true } })
        .eq("id", action.id).eq("status", "pending").select("id").maybeSingle();
      if (cancelError || !cancelled) throw new Error("Esta alteração já foi processada e não pode ser cancelada.");
      await saveAssistantMessage(supabase, thread.id, userId, `Alteração cancelada. ${action.summary}`);
      return { ok: true, message: "Alteração cancelada." };
    }

    const { data: locked, error: lockError } = await supabase.from("copilot_actions")
      .update({ status: "executing" }).eq("id", action.id).eq("status", "pending").select("id").maybeSingle();
    if (lockError || !locked) throw new Error("Esta alteração já está sendo processada.");

    let executed: Awaited<ReturnType<typeof applyCopilotAction>>;
    try {
      executed = await applyCopilotAction(supabase, userId, action.tool_name, action.arguments);
    } catch (executionError) {
      const message = copilotToolErrorMessage(executionError);
      await supabase.from("copilot_actions").update({
        status: "failed",
        result: { erro: message },
      }).eq("id", action.id).eq("status", "executing");
      throw new Error(message);
    }

    const message = `Alteração confirmada e concluída. ${executed.summary}`;
    const { error: confirmError } = await supabase.from("copilot_actions").update({
      status: "completed",
      result: executed.result as Json,
    }).eq("id", action.id).eq("status", "executing");
    if (confirmError) return { ok: true, message: `${message} O histórico da ação não pôde ser atualizado.` };
    try {
      await saveAssistantMessage(supabase, thread.id, userId, message);
      await supabase.from("copilot_threads").update({ updated_at: new Date().toISOString() }).eq("id", thread.id);
    } catch (historyError) {
      console.error("copilot confirmation history", historyError);
    }
    return { ok: true, message };
  });
