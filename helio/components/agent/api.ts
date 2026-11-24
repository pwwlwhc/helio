export async function agentRequest<Result>(body?: object): Promise<Result> {
  const response = await fetch("/api/agent", body
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Não foi possível concluir a solicitação.");
  return result as Result;
}
