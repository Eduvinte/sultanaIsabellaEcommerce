import { createHash } from 'node:crypto';
import { shopName, instagramUrl } from '../shared/brand.js';
import { estimates } from '../shared/shipping.js';

// Los datos de identificación solo se incorporan a la copia pública al autorizarlos.
// El texto de cada compra se conserva aunque cambien el titular o las condiciones.
export function storeInfo(env, shipping) {
  const name = env.SELLER_NAME?.trim();
  const rut = env.SELLER_RUT?.trim();
  const address = env.SELLER_ADDRESS?.trim();
  const identified = Boolean(env.SELLER_PUBLIC === '1' && name && rut && address);
  const seller = name === shopName ? shopName : [shopName, name].join(' · ');
  const sections = [
    {
      id: 'contacto', title: 'Contacto y vendedor',
      items: [
        ['Quién vende', identified
          ? [seller, 'RUT ' + rut, 'Domicilio legal en ' + address].join(' · ')
          : shopName + ' prepara su colección en Colina, Región Metropolitana de Santiago, Chile.'],
        ['Cómo contactarnos', 'Para consultas o reclamos, escribe a contacto@celisajoyas.com. También puedes enviarnos un mensaje en Instagram a ' + instagramUrl],
        ['Ayuda con una compra', 'Para consultar un pedido o su seguimiento, escribe a pedidos@celisajoyas.com. Para cambios, retracto o garantía, usa devoluciones@celisajoyas.com. Indica tu número de pedido si lo tienes a mano. Nunca envíes claves ni datos de tu tarjeta.']
      ]
    },
    {
      id: 'terminos', title: 'Términos y condiciones',
      items: [
        ['Elegir una joya', 'Cada ficha describe la pieza, sus materiales, precio y disponibilidad. Revisa la cantidad, tus datos y la modalidad de entrega antes de pagar. Puedes volver a la bolsa para corregirlos.'],
        ['Precios y descuentos', 'Los precios se muestran en pesos chilenos con los impuestos aplicables incluidos. Las ofertas se aplican antes del código de descuento. El resumen separa productos, descuentos y despacho, e indica el total que pagarás en SumUp.'],
        ['Reserva y pago', 'Al iniciar el pago reservamos las piezas durante 30 minutos. SumUp procesa el pago en su propia página. Si el intento se rechaza, revisa el estado del pedido antes de volver a intentarlo. Si el enlace vence o se cancela sin pago, se libera la reserva.'],
        ['Confirmación', 'Una vez verificado el pago, te enviaremos por correo el detalle de la compra y una copia de sus condiciones. Guarda el comprobante de SumUp. Si necesitas ayuda para obtenerlo, escribe a pedidos@celisajoyas.com.'],
        ['Tus derechos', 'Se aplica la legislación chilena. Estas condiciones respetan tus derechos como consumidor. Puedes acudir al SERNAC o a los tribunales competentes.']
      ]
    },
    {
      id: 'entregas', title: 'Despachos y retiro',
      items: [
        ['Despacho desde Colina', 'Elige tu región y comuna para consultar cobertura y costo. Antes de pagar, comprueba la dirección y el teléfono de quien recibirá las joyas. Al registrar el envío te informaremos el transportista y el número de seguimiento.'],
        ['Plazos estimados', 'Desde la confirmación del pago, calcula ' + estimates.home + ' para la entrega habitual y ' +
          estimates.distant + ' para Arica y Parinacota, Tarapacá, Antofagasta, Atacama, Aysén y Magallanes. Estos rangos ya incluyen la preparación. Contamos de lunes a viernes, excepto feriados. Al elegir la comuna verás el plazo de tu pedido.'],
        ...(shipping?.pickup ? [['Retiro gratuito en Colina', 'Calcula ' + estimates.pickup +
          ' desde la confirmación del pago. Te contactaremos para acordar el punto y la hora de retiro. Espera nuestra confirmación antes de ir.']] : []),
        ...(shipping?.collect ? [['Envíos por pagar', 'Si eliges esta modalidad, pagas el transporte directamente al recibir. El despacho queda fuera del total cobrado por SumUp.']] : []),
        ['Problemas con la entrega', 'Si tu pedido se retrasa, llega incompleto o presenta daños, contáctanos en pedidos@celisajoyas.com. Te ayudaremos a resolverlo con el transportista.']
      ]
    },
    {
      id: 'devoluciones', title: 'Cambios, retracto y garantía',
      items: [
        ['Derecho a retracto', 'Si compraste por internet y te arrepentiste, puedes ejercer el retracto dentro de los 10 días siguientes a la recepción de la joya. Si no recibiste la confirmación escrita con copia íntegra de las condiciones, el plazo se extiende a 90 días.'],
        ['Cómo devolver una pieza', 'Escribe a devoluciones@celisajoyas.com dentro del plazo e indica qué pieza quieres devolver. Coordinaremos la entrega. Para el retracto, devuelve la joya sin uso y en buen estado, junto con su embalaje, accesorios y demás elementos originales en buen estado o su valor si te lo informamos previamente.'],
        ['Garantía legal de seis meses', 'Si una joya nueva tiene una falla cubierta por la garantía legal, durante los seis meses siguientes a su recepción puedes elegir entre reparación gratuita, cambio o devolución del dinero. Presenta el comprobante u otro respaldo de la compra. Para ejercer la garantía no exigimos el embalaje original.'],
        ['Cambios por preferencia', 'Si prefieres otra talla o diseño, escríbenos para consultar disponibilidad. Esta gestión es independiente del retracto y la garantía legal.'],
        ['Reembolsos', 'Tramitamos los reembolsos a través de SumUp y te informamos por correo una vez que confirme el monto. El abono puede tardar en aparecer en tu cuenta según el banco. En caso de retracto, devolveremos las sumas pagadas sin retenciones lo antes posible y antes de que se cumplan 45 días desde tu comunicación.']
      ]
    },
    {
      id: 'privacidad', title: 'Política de privacidad',
      items: [
        ['Responsable', 'El vendedor identificado en la sección de contacto es responsable del tratamiento de tus datos en esta tienda. Puedes escribirle a contacto@celisajoyas.com.'],
        ['Qué información usamos', 'Recibimos los datos que ingresas al comprar o contactarnos, incluidos nombre, correo, teléfono, notas, dirección y datos de quien recibe. Registramos los productos elegidos, el estado de la compra, las referencias de pago, el seguimiento y las devoluciones. SumUp recibe los datos de la tarjeta en su página de pago.'],
        ['Para qué los usamos', 'Usamos estos datos para atender consultas, gestionar y entregar tu pedido, verificar pagos y resolver solicitudes de posventa. Nos basamos en la preparación y ejecución de la compra y en el cumplimiento de las obligaciones legales aplicables. Sin los datos necesarios para el despacho no podremos enviar el pedido.'],
        ['Servicios que intervienen', 'La tienda se aloja en Railway. SumUp procesa los pagos, Resend envía las notificaciones y Cloudflare y Gmail intervienen en la recepción de consultas. Compartimos con el transportista los datos necesarios para la entrega. Algunos proveedores pueden procesar información fuera de Chile. Si usas Instagram, también se aplican las políticas de esa plataforma.'],
        ['Almacenamiento', 'Tu navegador guarda la bolsa y referencias temporales para volver del pago. Puedes borrar estos datos desde el navegador. Conservamos los antecedentes de las compras durante el tiempo necesario para atender pedidos, garantías y reclamos y cumplir los plazos legales y tributarios aplicables.'],
        ['Tus derechos', 'Puedes solicitar acceso, rectificación, supresión, oposición, bloqueo o portabilidad cuando corresponda. Escribe a contacto@celisajoyas.com con tu solicitud. Verificaremos tu identidad por un medio seguro. Puedes reclamar ante la autoridad competente en protección de datos.']
      ]
    }
  ];
  const version = createHash('sha256').update(JSON.stringify(sections)).digest('hex');
  return { sections, version, ready: identified };
}

export function conditionsText(info) {
  return info.sections.map(({ title, items }) =>
    [title, ...items.map(([heading, text]) => heading + '\n' + text)].join('\n\n')
  ).join('\n\n');
}
