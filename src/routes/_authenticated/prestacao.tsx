import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { ExternalLink, Loader2, Receipt } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { RequireModulePerm } from "@/components/RequireModulePerm";

export const Route = createFileRoute("/_authenticated/prestacao")({
  component: () => (
    <RequireModulePerm module="prestacao">
      <PrestacaoPage />
    </RequireModulePerm>
  ),
});

function PrestacaoPage() {
  const [loading, setLoading] = useState(false);

  const acessarPrestaContas = () => {
    setLoading(true);
    // Nunca coloque tokens de acesso/refresh na URL: a URL pode ficar em logs,
    // histórico do navegador e ferramentas de análise. O sistema externo deve
    // usar uma integração segura própria (por exemplo, um portal autenticado).
    window.open("https://prestacontasms.lovable.app/auth", "_blank", "noopener,noreferrer");
    setLoading(false);
  };

  useEffect(() => {}, []);

  return (
    <div className="flex h-[80vh] items-center justify-center p-4">
      <Card className="w-full max-w-md shadow-lg text-center">
        <CardHeader className="space-y-4">
          <div className="mx-auto h-16 w-16 rounded-full bg-primary/10 flex items-center justify-center">
            <Receipt className="h-8 w-8 text-primary" />
          </div>
          <CardTitle className="text-2xl">Módulo de Prestação de Contas</CardTitle>
          <CardDescription>A gestão de prestação de contas foi movida para um sistema dedicado.</CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground mb-8">
            Abra o sistema dedicado de prestação de contas. O acesso deve ser confirmado no portal externo.
          </p>
          <Button size="lg" className="w-full h-14 text-base" onClick={acessarPrestaContas} disabled={loading}>
            {loading ? <Loader2 className="h-5 w-5 mr-2 animate-spin" /> : <ExternalLink className="h-5 w-5 mr-2" />}
            Acessar Presta Contas
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
