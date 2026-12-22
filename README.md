# Sultana Isabella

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

## Probar la tienda

El catálogo inicial contiene cuatro piezas de demostración con fotos generadas y precios en MXN. Hay una oferta en el collar y el código de prueba `ISABELLA10` descuenta 10 % de la bolsa. El precio de oferta se aplica primero. El código se calcula sobre el subtotal resultante.

La selección y los materiales se inspiraron en el [perfil de Sultana Isabella](https://www.instagram.com/sultana_isabella/). Las imágenes de `public/images/` se crearon con ImageGen. La portada combina un fondo verde jade con un arete de plata martillada, un anillo de cobre y una perla. Las cuatro fotografías de producto usan piedra clara y seda rosa.

- **Productos** permite crear, editar, publicar, ocultar y eliminar piezas, además de subir fotos JPG, PNG o WebP.
- **Inventario** aplica aumentos o reducciones al stock actual. Las piezas agotadas permanecen visibles si siguen publicadas.
- **Ofertas** fija un precio especial por producto, con fechas opcionales.
- **Códigos promocionales** admite importes fijos o porcentajes, compra mínima, fechas y límite de usos.
- **Pedidos** registra los datos de contacto y las piezas. Un pedido pendiente reserva inventario y consume un uso del código. Cancelarlo devuelve las unidades y libera el uso. La confirmación con el cliente, el cobro y el envío se coordinan fuera de la aplicación.

## Configuración

El servidor lee un archivo `.env` si existe. Los valores opcionales son:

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
