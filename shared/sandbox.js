// Montos internos en centésimos. Los descuentos de una línea se prorratean
// acumulativamente para asignar cada peso exactamente una vez.
export function lineRefund(order, product, previous, count) {
  let before = 0;
  const goods = order.total - (order.delivery?.fee ?? 0);
  const paid = amount => Math.round(amount / order.subtotal * (goods / 100)) * 100;
  for (const line of order.lines) {
    if (line.id === product) {
      const start = before + previous * line.price;
      return paid(start + count * line.price) - paid(start);
    }
    before += line.quantity * line.price;
  }
  return 0;
}

export const states = {
  CREATING: 'Iniciando', UNKNOWN: 'Por conciliar', PENDING: 'Pendiente', PAID: 'Pagado en prueba',
  FAILED: 'Rechazado', EXPIRED: 'Vencido', ERROR: 'No iniciado', CANCELLED: 'Cancelado',
  PARTIAL: 'Reembolso parcial', REFUNDED: 'Reembolsado', DISPUTED: 'Contracargo',
  REVERSED: 'Pago revertido', REVIEW: 'En revisión', REFUND_PENDING: 'Reembolso en curso'
};
export const shipments = {
  WAITING: 'Sin preparar', PREPARING: 'En preparación', READY: 'Listo para retiro', SENT: 'Enviado', DELIVERED: 'Entregado', CANCELLED: 'Cancelado'
};
export const returns = {
  REQUESTED: 'Solicitada', APPROVED: 'Aprobada', DENIED: 'Denegada', RECEIVED: 'Recibida',
  SENDING: 'Enviando a SumUp', CHECK: 'Por confirmar', CONFIRMED: 'Reembolsada', FAILED: 'Fallida'
};
export const stockLabels = {
  LEGACY: 'Sin movimiento', RESERVED: 'Reservado', SOLD: 'Descontado', RELEASED: 'Liberado',
  CONFLICT: 'Revisar disponibilidad', NONE: 'Sin inventario'
};
export const openReturn = item => !['CONFIRMED', 'DENIED', 'FAILED'].includes(item.status);
export const refundable = state => ['PAID', 'PARTIAL'].includes(state);
