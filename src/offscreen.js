// Model host placeholder: Prompt API detection only in skeleton.
// No network calls. Model weights are never fetched without user action.
export async function detectLocalModel(){
  const hasPromptApi = typeof self !== "undefined" && "LanguageModel" in self;
  return {promptApi:hasPromptApi, webgpu:!!navigator.gpu, networkUsed:false};
}
