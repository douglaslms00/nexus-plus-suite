import { useEffect } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useCurrentUser } from "@/lib/permissions";

export const Route = createFileRoute("/_authenticated/copilot/")({ component: CopilotHome });

function CopilotHome() {
  const { data: user } = useCurrentUser();
  const navigate = Route.useNavigate();
  const threadQuery = useQuery({
    queryKey: ["copilot-single-thread", user?.id],
    enabled: !!user?.id,
    queryFn: async () => {
      const { data, error } = await supabase.from("copilot_threads")
        .select("id").eq("user_id", user!.id)
        .order("updated_at", { ascending: false }).limit(1).maybeSingle();
      if (error) throw error;
      if (data) return data.id;
      const created = await supabase.from("copilot_threads")
        .insert({ user_id: user!.id }).select("id").single();
      if (created.error) throw created.error;
      return created.data.id;
    },
  });
  useEffect(() => {
    if (threadQuery.data) navigate({ to: "/copilot/$threadId", params: { threadId: threadQuery.data }, replace: true });
  }, [threadQuery.data, navigate]);
  return <div className="flex flex-1 items-center justify-center p-8 text-sm text-muted-foreground">{threadQuery.isError ? "Não foi possível abrir a conversa. Feche e tente novamente." : "Preparando sua conversa…"}</div>;
}
