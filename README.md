# Celisa Joyas

Tienda de joyas en español y panel administrativo. El catálogo, las imágenes que se suben al panel, las promociones y los pedidos se guardan en SQLite.

## Abrir en local

Requiere Node.js 24 o posterior.

```sh
npm ci
npm run dev
```

- [Tienda](http://127.0.0.1:5173/)
- [Administración](http://127.0.0.1:5173/admin)
- En el primer arranque local se crea `data/admin-inicial.txt` con el correo y una contraseña aleatoria. Si defines `ADMIN_EMAIL` y `ADMIN_PASSWORD`, usa esos valores.

## Cuentas de administración

La cuenta principal conserva sus credenciales y sesiones. Las cuentas adicionales gestionan la tienda desde `/admin`, cada una con su correo y contraseña. Solo la cuenta principal puede consultar, invitar y revocar accesos mediante la API. Estas operaciones requieren su sesión y las modificaciones requieren volver a introducir su contraseña.

| Operación | Solicitud |
| --- | --- |
| Revisar invitaciones y cuentas | `GET /api/admin/accounts` |
| Enviar una invitación | `POST /api/admin/invitations` con `email` de destino y `password` de la cuenta principal |
| Enviar un enlace de cambio de contraseña a una cuenta adicional activa | `POST /api/admin/password-resets` con `email` de destino y `password` de la cuenta principal |
| Revocar una cuenta adicional o una invitación | `POST /api/admin/accounts/:id/revoke` con `password` de la cuenta principal. También cierra las sesiones de esa cuenta. |

La invitación usa el dominio HTTPS de `PUBLIC_ORIGIN` y el remitente configurado en Resend. Vence a las 24 horas. Se consume al guardar la contraseña y solo se conserva un resumen del código hasta ese momento. Una invitación vigente o una cuenta activa impiden otro envío al mismo correo. Si vence, la cuenta principal puede enviar una nueva. Si hay un error de red, revisa el envío en Resend antes de reintentar. Mantén las credenciales y enlaces de invitación fuera de registros y del repositorio.

Para una cuenta ya activada, usa el cambio de contraseña. El enlace vence en una hora y se usa una sola vez. La clave anterior y las sesiones se mantienen hasta que la persona guarda la nueva contraseña. En ese momento se cierran solo las sesiones de esa cuenta.

## Probar la tienda

El catálogo inicial contiene cuatro piezas de demostración con fotos generadas. La moneda local predeterminada es MXN y el servicio de Chile utiliza CLP. Hay una oferta en el collar y el código de prueba `CELISA10` descuenta 10 % de la bolsa. El precio de oferta se aplica primero. El código se calcula sobre el subtotal resultante.

El enlace de la tienda se mantiene en el [Instagram actual](https://www.instagram.com/sultana_isabella/). Las imágenes de `public/images/` se crearon con ImageGen. La portada combina un fondo verde jade con un arete de plata martillada, un anillo de cobre y una perla. Las cuatro fotografías de producto usan piedra clara y seda rosa.

- **Productos** permite crear, editar, publicar, ocultar y eliminar piezas, además de subir fotos JPG, PNG o WebP.
- **Inventario** aplica aumentos o reducciones al stock actual. Las piezas agotadas permanecen visibles si siguen publicadas.
- **Ofertas** fija un precio especial por producto, con fechas opcionales.
- **Códigos promocionales** admite importes fijos o porcentajes, compra mínima, fechas y límite de usos.
- **Pedidos** registra los datos de contacto, las piezas y la entrega. Un pedido pendiente reserva inventario y consume un uso del código. Cancelarlo devuelve las unidades y libera el uso. Con SumUp activo, el proveedor confirma el pago.

## SumUp para clientes en Chile

Para preparar SumUp en producción con ventas cerradas, mantén `STORE_PREVIEW=1`, `SUMUP_ENV=production`, `SUMUP_LIVE_ENABLED=1`, `SUMUP_SANDBOX_ENABLED=0`, `FLOW_ENABLED=0`, `SELLER_PUBLIC=0` y `ORDER_EMAILS_ENABLED=0`. El panel permite editar el catálogo. El servidor bloquea la creación de pedidos y los cobros. Ejecuta `npm test` para comprobar el proceso con respuestas simuladas.

1. Guarda `SUMUP_LIVE_API_KEY` y `SUMUP_LIVE_MERCHANT_CODE` del comercio chileno como variables privadas del servidor. Reemplaza cualquier clave compartida antes de abrir ventas. Comprueba que el comercio admite pagos en línea.
2. Revisa las fichas, precios, inventario, cupones, tarifas y plazos antes de abrir. Configura `CURRENCY=CLP` y `PUBLIC_ORIGIN` con el origen HTTPS exacto sin barra final. Confirma el inicio de actividades, el titular, su giro y el [modelo de emisión del SII](https://www.sii.cl/destacados/boleta_electronica_voucher/). Comprueba la entrega del comprobante de SumUp al cliente en ventas web. El correo de la tienda confirma el pedido.
3. Revisa los textos de `/informacion` y los [datos de identificación del vendedor](https://www.bcn.cl/leychile/navegar?idNorma=1165504). Solo cuando el titular autorice su publicación, configura en el servidor `SELLER_NAME` (nombre, razón social o nombre de fantasía), `SELLER_RUT`, `SELLER_ADDRESS` (domicilio legal completo con comuna y región) y `SELLER_PUBLIC=1`. Al hacerlo quedan visibles para cualquiera, incluso en vista previa. Sin todos esos valores, el servidor bloquea los pedidos nuevos de SumUp.
4. Solo al abrir ventas, después de configurar Resend, despliega `STORE_PREVIEW=0` y `ORDER_EMAILS_ENABLED=1` manteniendo las demás variables de producción. Evita cambiar las credenciales de comercio o pausar el servicio con cobros pendientes de verificar.

La tienda exige aceptar las condiciones vigentes antes de iniciar cada compra con SumUp. Guarda texto, versión y fecha en `order_conditions` e incluye esa copia en la confirmación de pago. Los textos se editan en `server/store-info.js`. Los plazos en `shared/shipping.js` contemplan 1 a 2 días hábiles de preparación y toman como referencia los servicios de [CorreosChile](https://www.correos.cl/paqueteria-personas). Las seis regiones con tarifa especial usan el rango más amplio. Valida las rutas, cobertura y condiciones para joyas con el transportista elegido.

La tienda reserva inventario, calcula el importe en pesos con descuento y entrega, verifica el perfil de comercio y solicita una [página de pago de SumUp](https://developer.sumup.com/online-payments/checkouts/hosted-checkout/). El cliente regresa al comprobante privado de la tienda. El servidor usa `/api/sumup/live/webhook` para recibir [avisos de estado](https://developer.sumup.com/online-payments/webhooks/) y contrasta el pedido y la transacción con la API antes de confirmarlos.

Si se pierde una respuesta, se busca el cobro por referencia. Un intento fallido puede reintentarse en el mismo enlace. Un vencimiento confirmado libera la reserva. Consulta **Pedidos → Verificar pago en SumUp** ante una discrepancia y revisa el panel del comercio antes de repetir cualquier operación. **Cancelar pedido pendiente** comprueba el pago y pide a SumUp que desactive el enlace antes de liberar la reserva. Si el pago ya se completó, no existe cancelación por esta vía.

En **Pedidos → Registrar solicitud de devolución**, guarda el monto solicitado y el motivo interno cuando recibas la petición del cliente. Solo puede haber una solicitud abierta por pedido. El reembolso real se tramita por separado en SumUp. **Verificar reembolsos en SumUp** consulta los movimientos sin devolver dinero ni reponer existencias. Una solicitud se cierra automáticamente cuando el importe confirmado desde su registro coincide con lo solicitado. Revisa las diferencias antes de cerrar manualmente. El servidor también comprueba las solicitudes abiertas cada cinco minutos y las demás ventas de los últimos 90 días cada seis horas, en tandas de hasta diez por ciclo. Los contracargos requieren revisión en SumUp.

Al actualizar a Celisa Joyas se conserva el archivo SQLite del volumen existente. Las instalaciones nuevas crean `celisa.sqlite`. Las referencias nuevas empiezan por `CJ-`. La migración conserva el historial de pedidos, las bolsas guardadas, el acceso de administración y los enlaces anteriores.

## Correo transaccional de Celisa Joyas

El [dominio de envío en Resend](https://resend.com/domains) es `celisajoyas.com`. Comprueba en ese panel los registros DKIM y SPF que corresponden al dominio. Para recibir respuestas, verifica el buzón de destino en [Cloudflare Email Routing](https://developers.cloudflare.com/email-service/get-started/route-emails/) y configura reglas individuales para `pedidos`, `contacto` y `devoluciones`. Deja el comodín desactivado. Las respuestas de los compradores se dirigen al remitente de la tienda.

En Railway, guarda `RESEND_API_KEY` con una [clave de solo envío](https://resend.com/docs/dashboard/api-keys/introduction) limitada al dominio y configura `RESEND_FROM=pedidos@celisajoyas.com`. Mantén `ORDER_EMAILS_ENABLED=0` durante la preparación. Solo con la autorización para enviar y SumUp en producción se activa `ORDER_EMAILS_ENABLED=1`. Las pruebas de Sandbox siguen aisladas.

Se genera un aviso por pago verificado, otro al registrar el primer número de seguimiento y otro al confirmar la entrega. Las correcciones posteriores del número no envían un segundo mensaje. Los pedidos previos a la activación no generan avisos retroactivos. En el detalle del pedido, **Aceptado por Resend** indica que la API aceptó el envío. La entrega final se consulta en [Emails](https://resend.com/emails).

| Aviso al comprador | Cuándo se prepara |
| --- | --- |
| Pago rechazado | Una vez por pedido, con enlace al comprobante privado mientras siga vigente. Si cambia el estado o vence el plazo, se omite cualquier reintento del correo pendiente. |
| Pedido cancelado | Después de desactivar en SumUp un pedido pendiente desde el panel. |
| Pedido vencido | Cuando SumUp confirma el vencimiento sin pagos exitosos o en curso. |
| Solicitud de devolución recibida | Una vez por solicitud registrada, con el monto solicitado. El motivo queda en el panel. |
| Reembolso confirmado | Al aumentar el importe confirmado por SumUp, con el abono nuevo y el acumulado. Una solicitud, una respuesta pendiente y un contracargo no lo generan. |

Para revisar estos cinco avisos en Sandbox, abre **Monitoreo → Correo** y despliega **Vista previa del correo**. Se conserva el texto de prueba con un marcador en lugar del enlace privado, sin ponerlo en la cola de Resend. Las simulaciones están separadas de los pedidos reales.

Para avisar a la tienda de cada venta, configura `SALES_NOTIFY_TO` en las variables privadas de Railway con una sola dirección de correo. Al confirmar el pago se prepara un mensaje independiente con el número de pedido, el total y el enlace al panel. Usa la misma activación de producción que los correos a clientes. Si falta el destino, solo se generan correos para el cliente. Si el destino cambia, los avisos internos pendientes quedan en **Revisar** y no se envían al buzón anterior ni al nuevo.

La cola de SQLite mantiene el mensaje hasta que Resend lo acepta o requiere revisión. Reintenta los fallos temporales con la misma [clave de idempotencia](https://resend.com/docs/dashboard/emails/idempotency-keys). Si aparece **Revisar**, comprueba el estado del envío en Resend antes de volver a comunicarte con el cliente. Los fallos de correo no cambian el pago ni el inventario.

## Pagos con Flow en Chile

El cobro en línea está desactivado por defecto. Para trabajar en local, ejecuta `npm test`. Las pruebas usan una base temporal y simulan la API de Flow. No usan las claves de `.env` ni realizan operaciones en sandbox o producción.

Configura las siguientes variables en el archivo local `.env` o en el gestor de secretos del servidor. No uses el prefijo `VITE_` para las claves. Los [ambientes de Flow](https://developers.flow.cl/docs/intro) requieren cuentas y credenciales independientes.

```dotenv
CURRENCY=CLP
FLOW_ENV=sandbox
FLOW_API_KEY=
FLOW_SECRET_KEY=
FLOW_ENABLED=0
PUBLIC_ORIGIN=
```

1. Configura las dos claves del mismo ambiente. `npm run flow:check` hace una consulta de solo lectura a ese ambiente y muestra el resultado sin datos de transacciones. Funciona sin dominio y con el cobro desactivado. Si Flow rechaza las claves, revisa el par y el ambiente.
2. Revisa los precios de demostración, las ofertas y los cupones. Cambiar de moneda mantiene el importe numérico. La tienda conserva los montos internamente en centésimas y los envía a Flow en pesos chilenos enteros.
3. Publica el servidor con almacenamiento persistente y asigna a `PUBLIC_ORIGIN` su origen HTTPS estable, sin ruta ni autenticación adicional. Deben ser accesibles desde Internet los POST a `/api/flow/confirm` y `/api/flow/return`. Usa `SECURE_COOKIES=1` en HTTPS. Este servidor requiere un proceso Node activo y un volumen persistente para SQLite, incluido el catálogo de imágenes.
4. Una vez comprobada la configuración, activa `FLOW_ENABLED=1` y reinicia el servidor. Prueba primero en sandbox. Para operar con dinero real se requieren `FLOW_ENV=production` y sus propias claves. Mantén separadas las bases de pruebas y producción.

El cliente puede pagar con Flow o coordinar con la tienda. Desde **Pedidos → Ver pedido** también se puede generar y copiar un enlace de pago para un pedido manual pendiente en CLP. El enlace dura 30 minutos desde la creación. Compártelo solo con el comprador. Un total de cero se procesa manualmente.

El servidor consulta el [estado de la orden](https://developers.flow.cl/docs/tutorial-basics/status) al recibir la confirmación o el retorno del comprador. Solo confirma tras comprobar los identificadores, la moneda y el importe. Los rechazos y anulaciones liberan la reserva una sola vez. Si hay un corte de red, el servidor vuelve a consultar periódicamente. También puedes elegir **Verificar pago en Flow**. Si Flow nunca encuentra la orden, revisa su referencia con soporte antes de liberar la reserva. Los reembolsos no están automatizados.

## Vista previa en Railway

Vincula la rama de despliegue al servicio y monta un volumen en `/app/data`. Usa Node 24, `HOST=0.0.0.0`, `DATA_DIR=/app/data`, `NODE_ENV=production`, `CURRENCY=CLP`, `SECURE_COOKIES=1` y el origen HTTPS público. El servicio verifica la ruta del volumen antes de iniciar. Configura en Railway la compilación con `npm run build`, el arranque con `npm start` y la comprobación de salud en `/api/health`.

Con `STORE_PREVIEW=1` el catálogo, la bolsa y los descuentos funcionan, el servidor rechaza los pedidos y Flow queda deshabilitado. El panel permite gestionar los productos. Tras revisar los precios, cambia a `STORE_PREVIEW=0` para admitir pedidos manuales. Mantén `FLOW_ENABLED=0` hasta validar los pagos por separado.

Para generar el acceso en el primer arranque, configura `ADMIN_EMAIL` y `ADMIN_SETUP_PUBLIC_KEY` con la clave pública RSA en formato SPKI DER codificado en base64. La contraseña se genera en el servidor y se entrega cifrada en `admin-inicial.enc` dentro del volumen. Usa la clave privada local para descifrarla con RSA-OAEP y SHA-256. Guarda la clave privada fuera del repositorio. Para cambiar la contraseña puedes configurar `ADMIN_PASSWORD` en las variables privadas del servicio.

## Despachos manuales desde Colina

En [Administración → Despachos](/admin?seccion=despachos) puedes simular y guardar tarifas fijas en pesos chilenos por pedido. La tienda usa un listado local de [regiones y comunas de Chile](https://github.com/bastianolea/cut_comunas/blob/master/datos/cut_comuna.csv). Funciona con `CURRENCY=CLP` y sin credenciales de transporte.

Los valores iniciales extrapolan cinco consultas al [cotizador de CorreosChile](https://www.correos.cl/cotizador) para un paquete de hasta 500 g con entrega a domicilio desde Colina. Son estimaciones y se mantienen hasta que las edites.

| Región de destino | Precio inicial | Comunas consultadas |
| --- | ---: | --- |
| Metropolitana | $3.120 | Santiago |
| Arica y Parinacota, Tarapacá, Antofagasta, Atacama, Aysén y Magallanes | $5.420 | Antofagasta y Punta Arenas |
| Las demás regiones | $4.160 | Valparaíso y Concepción |

1. En **Excepciones por comuna**, reemplaza la tarifa regional o marca un destino sin cobertura. Pulsa **Aplicar regla** y luego **Guardar tarifas**. El simulador permite revisar los cambios antes de guardarlos.
2. El retiro gratuito en Colina está habilitado para coordinarlo con el cliente. Puedes desactivarlo, ofrecer envío por pagar al transportista o fijar un mínimo para despacho gratis a domicilio. El mínimo se evalúa sobre los productos después de descuentos.
3. La bolsa muestra el precio antes del pago. El servidor valida destino e importe y guarda la tarifa con cada pedido. En vista previa, prueba con datos ficticios desde la sesión de administración.
4. Elige el transportista en persona. En **Pedidos**, registra la empresa, el seguimiento y lo pagado en sucursal. La diferencia se calcula sin alterar el total del pedido. La tienda no solicita retiros ni genera etiquetas.

Para joyas, CorreosChile exige el envío como valor declarado. Revisa las [condiciones del servicio](https://www.correos.cl/web/correos-chile-empresas/condiciones-de-servicio) y confirma la aceptación, el precio y la cobertura antes del primer envío. El módulo no calcula recargos por peso, dimensiones o valor declarado.

## Compras de prueba con SumUp

En las variables privadas del servicio configura `SUMUP_API_KEY` y `SUMUP_MERCHANT_CODE` del comercio de prueba. Define `SUMUP_ENV=sandbox`, `SUMUP_SANDBOX_ENABLED=1`, `SUMUP_LIVE_ENABLED=0`, `STORE_PREVIEW=1`, `FLOW_ENABLED=0`, `CURRENCY=CLP` y `PUBLIC_ORIGIN` con el origen HTTPS sin barra final. La clave se usa solo en el servidor. Antes de crear cada pago, el servidor consulta a SumUp y exige que coincidan el comercio y la moneda y que `sandbox` sea verdadero.

1. Entra en `/admin?seccion=pedidos` y selecciona **Probar compra**. Solo la sesión de administración permite iniciar una prueba.
2. Agrega una pieza, aplica un cupón si corresponde, elige la entrega y pulsa **Probar con SumUp**. Usa únicamente una [tarjeta ficticia de SumUp](https://developer.sumup.com/online-payments/testing/) en la [página de pago alojada por SumUp](https://developer.sumup.com/online-payments/checkouts/hosted-checkout/).
3. Vuelve al panel desde la página de pago. El servidor verifica la referencia, el identificador, la moneda, el importe y el comercio mediante la API. La ruta pública `/api/sumup/webhook` recibe [avisos de SumUp](https://developer.sumup.com/online-payments/webhooks/) y consulta esa misma API. Si un pago queda pendiente, pulsa **Verificar**.

### Operación de Sandbox

- **Pedidos** separa la preparación, el envío, el seguimiento y la entrega del estado del cobro. Una compra pendiente reserva existencias y usos de cupón únicamente en la simulación. Las pruebas anteriores a esta versión conservan su historial sin alterar la disponibilidad. Los productos y cupones reales permanecen intactos.
- **Pagos** permite buscar, verificar, continuar, cancelar o reintentar una compra. Un enlace vigente se reutiliza. Un nuevo intento tras un vencimiento o cancelación vuelve a cotizar la bolsa y queda vinculado a la referencia anterior. Para simular un rechazo elige **Probar rechazo** y usa la tarjeta ficticia de fallo de autenticación indicada en el panel. El monto de $11 CLP por sí solo puede dar lugar a una aprobación en Chile. Siempre se respeta el resultado recibido de SumUp. Consulta la [guía de pruebas de SumUp](https://developer.sumup.com/online-payments/testing/).
- **Devoluciones** requiere una solicitud con motivo, aprobación y confirmación separada del envío a SumUp. Una devolución por pieza enviada requiere confirmar la recepción. Marca la reposición solo si se puede volver a vender. Para reembolsar sin devolución física usa el saldo o un monto específico. El servidor prorratea el descuento, comprueba el saldo y respeta los límites que comunica SumUp para la transacción. Un [reembolso](https://developer.sumup.com/api/transactions/refund/) solo se confirma con los movimientos del proveedor. Un pago revertido o con contracargo bloquea nuevos reembolsos y despachos.
- En pedidos enviados o entregados puedes registrar la recepción de una pieza aunque SumUp solo permita el reembolso total. La devolución por pieza excluye el despacho. Al confirmar la recepción, la reposición opcional se registra una sola vez. Si el importe no está permitido, la solicitud queda **Recibida** con el reembolso pendiente. Pulsa **Verificar** para consultar los [límites de la transacción](https://developer.sumup.com/api/schemas/Link/). Cuando sean compatibles, confirma el reembolso manualmente. Cambiar los límites no dispara un reembolso automático.
- **Monitoreo** registra verificaciones, errores, avisos, transiciones y quién actuó. El filtro Correo muestra las confirmaciones simuladas. No se envían mensajes externos ni se almacenan datos de tarjeta.

El servidor revisa hasta 15 operaciones vencidas por ciclo de un minuto. Consulta las pendientes cada minuto, los rechazos cada cinco minutos y las ventas confirmadas cada seis horas. Después del primer cobro consulta la transacción directamente para reconocer devoluciones externas y contracargos. Si una respuesta de creación se pierde, intenta recuperar el pago por referencia. Si se interrumpe un reembolso, conserva el bloqueo de envío y vuelve a consultar el movimiento. Si persiste «Por confirmar», revisa el historial en SumUp antes de cualquier otra acción. No repitas el reembolso por otra vía sin comprobar el resultado.

Los datos de prueba se conservan separados de los pedidos de clientes en el mismo volumen SQLite. Para ocultar las pruebas y detener la conciliación de Sandbox establece `SUMUP_SANDBOX_ENABLED=0`. Sandbox también se deshabilita al salir de la vista previa.

## Configuración

El servidor lee un archivo `.env` si existe.

| Variable | Uso |
| --- | --- |
| `HOST` / `PORT` | Dirección y puerto. Por defecto, `127.0.0.1:5173`. |
| `DATA_DIR` | Directorio de SQLite. Por defecto, `data`. Al alojar la tienda, usa un volumen persistente. |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Cuenta administrativa. Al definir una contraseña de al menos 12 caracteres se reemplaza la contraseña anterior en el arranque. |
| `CURRENCY` | Moneda de catálogo, por ejemplo `MXN`, `COP` o `USD`. Cambiarla no convierte precios. |
| `DEMO_CATALOG=0` | Inicia una base nueva sin joyas ni promociones de prueba. |
| `SECURE_COOKIES=1` | Configura la cookie de sesión para HTTPS. También se activa con `NODE_ENV=production`. |
| `PUBLIC_ORIGIN` | Origen público completo, por ejemplo `https://tienda.example`, si el proxy cambia el encabezado de host. |

Para servir los archivos compilados usa `npm run build` y después `npm start`. En producción configura HTTPS en el proxy, las credenciales del administrador y un directorio de datos persistente. Sustituye el catálogo de ejemplo y define moneda, cobro y envíos antes de publicar para clientes.
