import { useEffect, useRef, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowLeft, Check, ShieldCheck, X, Paperclip } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { askCopilot, resolveCopilotAction } from "@/lib/copilot.functions";
import { Conversation, ConversationContent, ConversationEmptyState, ConversationScrollButton } from "@/components/ai-elements/conversation";
import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import { PromptInput, PromptInputFooter, PromptInputSubmit, PromptInputTextarea, usePromptInputAttachments } from "@/components/ai-elements/prompt-input";
import { Shimmer } from "@/components/ai-elements/shimmer";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/_authenticated/copilot/$threadId")({ component: ThreadPage });

type Stored = { role: "user" | "assistant"; parts: { type: "text"; text: string }[] };

function AttachmentChips() {
  const att = usePromptInputAttachments();
  if (!att.files.length) return null;
  return (
    <div className="flex flex-wrap gap-2 px-3 pt-3">
      {att.files.map((f) => (
        <span key={f.id} className="flex max-w-56 items-center gap-1 rounded-md border bg-muted px-2 py-1 text-xs">
          {f.mediaType?.startsWith("image/") ? <img src={f.url} alt={`Prévia de ${f.filename}`} className="h-6 w-6 shrink-0 rounded object-cover" /> : <Paperclip className="h-3.5 w-3.5 shrink-0" />}
          <span className="min-w-0 truncate">{f.filename}</span>
          <button type="button" className="ml-1 shrink-0 text-muted-foreground hover:text-foreground" onClick={() => att.remove(f.id)} aria-label={`Remover anexo ${f.filename}`}>×</button>
        </span>
      ))}
    </div>
  );
}

function AttachButton() {
  const att = usePromptInputAttachments();
  return (
    <Button type="button" variant="ghost" size="sm" onClick={() => att.openFileDialog()} aria-label="Anexar foto ou arquivo">
      <Paperclip className="mr-1.5 h-4 w-4" /> Anexar
    </Button>
  );
}

function ThreadPage() {
  const { threadId } = Route.useParams();
  return <ThreadChat key={threadId} threadId={threadId} />;
}

function ThreadChat({ threadId }: { threadId: string }) {
  const qc = useQueryClient();
  const ask = useServerFn(askCopilot);
  const resolveAction = useServerFn(resolveCopilotAction);
  const [text, setText] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const msgs = useQuery({
    queryKey: ["copilot-messages", threadId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("copilot_messages")
        .select("id,ui_message")
        .eq("thread_id", threadId)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data.map((r) => ({ id: r.id, ...(r.ui_message as unknown as Stored) }));
    },
  });

  const actions = useQuery({
    queryKey: ["copilot-actions", threadId],
    queryFn: async () => {
      const { data, error } = await supabase.from("copilot_actions")
        .select("id,summary,tool_name,expires_at")
        .eq("thread_id", threadId).eq("status", "pending")
        .gt("expires_at", new Date().toISOString())
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data;
    },
  });

  const send = useMutation({
    mutationFn: (v: { text: string; files: { filename: string; mediaType: string; dataUrl: string }[] }) =>
      ask({ data: { threadId, text: v.text, files: v.files } }),
    onMutate: (v) => setPending([v.text, ...v.files.map((f) => `📎 ${f.filename}`)].filter(Boolean).join("\n")),
    onSettled: async () => {
      await qc.invalidateQueries({ queryKey: ["copilot-messages", threadId] });
      await qc.invalidateQueries({ queryKey: ["copilot-actions", threadId] });
      qc.invalidateQueries({ queryKey: ["copilot-threads"] });
      setPending(null);
      inputRef.current?.focus();
    },
    onError: (e: Error) => toast.error(e.message || "Não foi possível conversar com o Copilot."),
  });

  const resolve = useMutation({
    mutationFn: ({ actionId, decision }: { actionId: string; decision: "confirm" | "cancel" }) =>
      resolveAction({ data: { actionId, decision } }),
    onSuccess: async (result) => {
      toast.success(result.message);
      await qc.invalidateQueries();
    },
    onError: async (error: Error) => {
      toast.error(error.message || "Não foi possível processar a alteração.");
      await qc.invalidateQueries({ queryKey: ["copilot-actions", threadId] });
    },
  });

  useEffect(() => inputRef.current?.focus(), []);

  const list = msgs.data ?? [];
  const showPending = pending && !list.some((m) => m.role === "user" && m.parts[0]?.text === pending && m === list[list.length - 1]);

  return (
    <>
      <div className="flex items-center gap-2 border-b p-2 sm:hidden">
        <Link to="/copilot" className="flex items-center gap-1 text-sm text-muted-foreground">
          <ArrowLeft className="h-4 w-4" /> Conversas
        </Link>
      </div>
      <Conversation className="min-h-0">
        <ConversationContent className="mx-auto w-full max-w-3xl">
          {list.length === 0 && !pending && !msgs.isLoading && (
            <ConversationEmptyState
              title="Sobre o que vamos falar?"
              description="Consulte funcionários, documentos, tarefas e estoque ou peça uma alteração para confirmar."
            />
          )}
          {list.map((m) => (
            <Message key={m.id} from={m.role}>
              <MessageContent>
                {m.role === "assistant" ? (
                  <MessageResponse>{m.parts.map((p) => p.text).join("")}</MessageResponse>
                ) : (
                  m.parts.map((p) => p.text).join("")
                )}
              </MessageContent>
            </Message>
          ))}
          {showPending && (
            <Message from="user">
              <MessageContent>{pending}</MessageContent>
            </Message>
          )}
          {send.isPending && (
            <Message from="assistant">
              <MessageContent>
                <Shimmer>Consultando o GestãoPro…</Shimmer>
              </MessageContent>
            </Message>
          )}
          {actions.data?.map((action) => {
            const working = resolve.isPending && resolve.variables?.actionId === action.id;
            return (
              <div key={action.id} className="my-3 rounded-xl border border-primary/30 bg-primary/5 p-4" role="group" aria-label="Alteração aguardando confirmação">
                <div className="flex items-start gap-3">
                  <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold">Revisar antes de alterar</p>
                    <p className="mt-1 text-sm">{action.summary}</p>
                    <p className="mt-2 text-xs text-muted-foreground">Nada foi salvo ainda. A permissão será conferida novamente na confirmação.</p>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap justify-end gap-2">
                  <Button type="button" variant="outline" size="sm" disabled={working} onClick={() => resolve.mutate({ actionId: action.id, decision: "cancel" })}>
                    <X className="mr-1.5 h-4 w-4" /> Cancelar
                  </Button>
                  <Button type="button" size="sm" disabled={working} onClick={() => resolve.mutate({ actionId: action.id, decision: "confirm" })}>
                    <Check className="mr-1.5 h-4 w-4" /> {working ? "Processando…" : "Confirmar alteração"}
                  </Button>
                </div>
              </div>
            );
          })}
        </ConversationContent>
        <ConversationScrollButton />
      </Conversation>
      <div className="mx-auto w-full max-w-3xl p-3">
        <PromptInput
          accept="image/*,application/pdf,text/plain,text/csv,application/csv,application/vnd.ms-excel,.pdf,.txt,.csv"
          multiple
          maxFiles={4}
          maxFileSize={5 * 1024 * 1024}
          onError={(e) => toast.error(e.code === "max_file_size" ? "Cada anexo pode ter até 5 MB." : e.code === "accept" ? "Envie imagem, PDF, TXT ou CSV." : "Máximo de 4 anexos.")}
          onSubmit={(msg) => {
            const t = msg.text.trim();
            const files = (msg.files ?? [])
              .filter((f) => typeof f.url === "string" && f.url.startsWith("data:"))
              .map((f) => ({ filename: f.filename ?? "arquivo", mediaType: f.mediaType ?? "application/octet-stream", dataUrl: f.url! }));
            if (files.length !== (msg.files ?? []).length) {
              toast.error("Não foi possível ler um dos anexos. Remova-o e selecione-o novamente.");
              return;
            }
            if ((!t && !files.length) || send.isPending) return;
            setText("");
            send.mutate({ text: t, files });
          }}
        >
          <AttachmentChips />
          <PromptInputTextarea
            ref={inputRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Ex.: quais materiais estão abaixo do estoque mínimo?"
          />
          <PromptInputFooter className="justify-between">
            <AttachButton />
            <PromptInputSubmit status={send.isPending ? "submitted" : undefined} disabled={send.isPending} />
          </PromptInputFooter>
        </PromptInput>
      </div>
    </>
  );
}
