import { QueryClient } from "@tanstack/react-query";
import { createRouter, useRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";

function DefaultErrorFallback({ error: rawError, reset }: { error: unknown; reset: () => void }) {
  const error = rawError instanceof Error ? rawError : new Error(String(rawError));
  const router = useRouter();
  return (
    <div className="flex min-h-[60vh] items-center justify-center px-4">
      <div className="max-w-md w-full text-center rounded-lg border bg-card p-6 shadow-sm">
        <h2 className="text-lg font-semibold">Ops, algo deu errado</h2>
        <p className="mt-2 text-sm text-muted-foreground break-words">{error.message}</p>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <button onClick={() => router.history.back()} className="rounded-md border px-4 py-2 text-sm">Voltar</button>
          <button onClick={() => { router.invalidate(); reset(); }} className="rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground">Tentar novamente</button>
          <a href="/" className="rounded-md border px-4 py-2 text-sm">Início</a>
        </div>
      </div>
    </div>
  );
}

function DefaultNotFound() {
  const router = useRouter();
  return (
    <div className="flex min-h-[60vh] items-center justify-center px-4">
      <div className="max-w-md text-center">
        <h1 className="text-5xl font-bold">404</h1>
        <p className="mt-2 text-sm text-muted-foreground">A página que você procura não existe ou foi movida.</p>
        <div className="mt-5 flex gap-2 justify-center">
          <button onClick={() => router.history.back()} className="rounded-md border px-4 py-2 text-sm">Voltar</button>
          <a href="/" className="rounded-md border px-4 py-2 text-sm">Ir para o início</a>
        </div>
      </div>
    </div>
  );
}

let browserQueryClient: QueryClient | undefined;

function getQueryClient() {
  if (typeof window === "undefined") {
    return new QueryClient({ defaultOptions: { queries: { staleTime: 1000 * 60 * 2, gcTime: 1000 * 60 * 30, refetchOnWindowFocus: false, retry: 1 } } });
  }
  if (!browserQueryClient) {
    browserQueryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 1000 * 60 * 2, gcTime: 1000 * 60 * 30, refetchOnWindowFocus: false, retry: 1 } } });
  }
  return browserQueryClient;
}

export const getRouter = () => {
  const queryClient = getQueryClient();
  return createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    defaultPreload: "intent",
    defaultPreloadStaleTime: 1000 * 30,
    defaultErrorComponent: DefaultErrorFallback,
    defaultNotFoundComponent: DefaultNotFound,
  });
};
