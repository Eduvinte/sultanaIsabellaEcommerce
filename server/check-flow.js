import { checkCredentials, configured, environment } from './flow.js';

if (!configured) {
  console.error('Configura FLOW_ENV, FLOW_API_KEY y FLOW_SECRET_KEY en el servidor.');
  process.exitCode = 1;
} else {
  try {
    await checkCredentials();
    console.log('Flow (' + environment + ') aceptó la consulta de solo lectura.');
  } catch (error) {
    const reason = error.http === 401 ? 'Revisa el ambiente y el par de claves.' : 'Verifica tu conexión y la configuración de Flow.';
    console.error('Flow (' + environment + ')', error.http || 'sin respuesta válida', error.code || '', reason);
    process.exitCode = 1;
  }
}
