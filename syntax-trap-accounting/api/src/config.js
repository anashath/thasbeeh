// Environment configuration. Nothing here is a secret default.
export function loadConfig(env = process.env) {
  const c = {
    port: Number(env.PORT || 8080),
    databaseUrl: env.DATABASE_URL,                 // Supabase pooler/direct URL for a role that may SET ROLE authenticated
    jwtSecret: env.SUPABASE_JWT_SECRET,            // HS256 projects
    jwksUrl: env.SUPABASE_JWKS_URL,                // asymmetric-key projects: https://<ref>.supabase.co/auth/v1/.well-known/jwks.json
    jwtIssuer: env.SUPABASE_JWT_ISSUER,            // optional
    corsOrigins: (env.CORS_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
    dbPoolMax: Number(env.DB_POOL_MAX || 10),
  };
  return c;
}
export function assertConfig(c) {
  const missing = [];
  if (!c.databaseUrl) missing.push('DATABASE_URL');
  if (!c.jwtSecret && !c.jwksUrl) missing.push('SUPABASE_JWT_SECRET or SUPABASE_JWKS_URL');
  if (missing.length) throw new Error('Missing configuration: ' + missing.join(', '));
}
