// Check text in memory. Return only a boolean so failures never log a match.
// The bundled Supabase publishable key is validated separately by readConfig.
const patterns = [
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/,
  /(?:gh[pousr]_|github_pat_|npm_|sk-|sb_secret_|sbp_|AKID|AKIA|ASIA|AIza|xox[baprs]-|glpat-)[\w-]{16,}/,
  /\beyJ[\w=-]{8,}\.[\w=-]{8,}\.[\w=-]{8,}/,
  /\bBearer\s+[\w./+=-]{12,}/i,
  /\b(?:https?|postgres(?:ql)?|mongodb(?:\+srv)?):\/\/[^\s/@:]+:[^\s/@]+@/i,
  /(?:^|[^\w]|_)(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret[_-]?(?:key|id)|_authToken|password|token)["']?\s*[:=]\s*["'][\w./+=-]{16,}/i,
  /(?:^|\n)\s*(?:export\s+)?(?:[\w-]*_)?(?:API_KEY|APIKEY|SECRET_KEY|SECRET_ID|CLIENT_SECRET|PASSWORD|TOKEN|ACCESS_TOKEN|REFRESH_TOKEN|_authToken)\s*=\s*[\w./+=-]{16,}/i
]

export function containsCredential(contents) {
  return patterns.some(pattern => pattern.test(contents))
}
