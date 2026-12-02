import { createSyncStoragePersister } from "@tanstack/query-sync-storage-persister";
import { OfflineBanner } from "@/components/OfflineBanner";
import { registerAppServiceWorker } from "@/lib/pwa-register";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  HeadContent,
  Scripts,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";

import appCss from "../styles.css?url";
import { reportLovableError } from "../lib/lovable-error-reporting";
import { supabase } from "@/integrations/supabase/client";
import { Toaster } from "@/components/ui/sonner";
import { SessionInactivityGuard } from "@/components/SessionInactivityGuard";
import type { QueryClient } from "@tanstack/react-query";
import { PersistQueryClientProvider, useQueryClient } from "@tanstack/react-query-persist-client";

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-5xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold">Página não encontrada</h2>
        <p className="mt-2 text-sm text-muted-foreground">A página que você procura não existe.</p>
        <Link to="/" className="mt-6 inline-flex rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground">
          Voltar ao início
        </Link>
      </div>
    </div>
  );
}

function ErrorComponent({ error: rawError, reset }: { error: unknown; reset: () => void }) {
  const error = rawError instanceof Error ? rawError : new Error(String(rawError));
  const router = useRouter();
  useEffect(() => { reportLovableError(error, { boundary: "root" }); }, [error]);
  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold">Algo deu errado</h1>
        <p className="mt-2 text-sm text-muted-foreground">Ocorreu um erro inesperado. Tente novamente.</p>
        <button onClick={() => { router.invalidate(); reset(); }} className="mt-6 rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground">
          Tentar novamente
        </button>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  ssr: false,
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { title: "GestãoPro — Sistema de Gestão" },
      { name: "description", content: "Plataforma de gestão de obra: funcionários, tarefas, EPIs, ativos e financeiro." },
      { name: "theme-color", content: "#0E1D40" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-status-bar-style", content: "black-translucent" },
      { name: "apple-mobile-web-app-title", content: "GestãoPro" },
      { name: "mobile-web-app-capable", content: "yes" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "manifest", href: "/manifest.webmanifest" },
      { rel: "icon", href: "/favicon.ico", sizes: "any" },
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      { rel: "icon", type: "image/png", sizes: "192x192", href: "/icon-192.png" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png", sizes: "180x180" },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return <html lang="pt-BR"><head><HeadContent /></head><body>{children}<Scripts /></body></html>;
}

function AuthListener() {
  const router = useRouter();
  const queryClient = useQueryClient();
  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") {
        void queryClient.cancelQueries();
        queryClient.clear();
        void router.navigate({ to: "/auth", replace: true, search: { expired: undefined, reset: undefined } });
        return;
      }
      // Não invalida todos os dados em TOKEN_REFRESHED/INITIAL_SESSION.
      // Isso evita dezenas de requisições repetidas a cada renovação de token.
      if (event === "SIGNED_IN" || event === "USER_UPDATED") {
        void router.invalidate();
        void queryClient.invalidateQueries({ predicate: (q) => {
          const key = q.queryKey[0];
          return key === "currentUser" || key === "profile" || key === "userRoles" || key === "my-module-perms";
        } });
      }
    });
    return () => subscription.unsubscribe();
  }, [router, queryClient]);
  return null;
}

let persister: ReturnType<typeof createSyncStoragePersister> | undefined;
function getPersister() {
  if (!persister) {
    persister = createSyncStoragePersister({ storage: window.localStorage, key: "gestaopro-offline-cache", throttleTime: 5000 });
  }
  return persister;
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  useEffect(() => { void registerAppServiceWorker(); }, []);
  return (
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={{
        persister: getPersister(),
        maxAge: 1000 * 60 * 60 * 24,
        buster: "v2",
        dehydrateOptions: { shouldDehydrateQuery: (q) => q.state.status === "success" },
      }}
    >
      <AuthListener />
      <SessionInactivityGuard />
      <Outlet />
      <OfflineBanner />
      <Toaster richColors position="top-right" />
    </PersistQueryClientProvider>
  );
}
