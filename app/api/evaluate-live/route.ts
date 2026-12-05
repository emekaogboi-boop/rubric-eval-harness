import { handleLiveEvaluation } from "@/lib/live-evaluation";

export async function POST(request: Request): Promise<Response> {
  return handleLiveEvaluation(request);
}
