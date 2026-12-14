import { handleRequest } from "./src/app/routes";

export default {
  async fetch(request: Request, env?: unknown): Promise<Response> {
    const bag = env !== null && typeof env === "object" ? (env as Record<string, string | undefined>) : undefined;
    return handleRequest(request, bag);
  },
} satisfies ExportedHandler;
