type RecordValue = Record<string, unknown>

function record(value: unknown): RecordValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("PayPal devolvió una respuesta inválida.")
  }
  return value as RecordValue
}

export function paypalOrder(value: unknown) {
  const order = record(value)
  if (typeof order.id !== "string" || typeof order.status !== "string") {
    throw new Error("PayPal devolvió una orden inválida.")
  }
  return { id: order.id, status: order.status }
}

export function validatePayPalOrder(
  value: unknown,
  expected: {
    orderId: string
    purchaseId: string
    amount: string
    currency: string
  }
) {
  const order = record(value)
  if (order.id !== expected.orderId) {
    throw new Error("La orden de PayPal no coincide con la compra.")
  }
  if (
    !Array.isArray(order.purchase_units) ||
    order.purchase_units.length !== 1
  ) {
    throw new Error("La orden de PayPal tiene unidades inválidas.")
  }
  const unit = record(order.purchase_units[0])
  const amount = record(unit.amount)
  if (
    unit.custom_id !== expected.purchaseId ||
    amount.value !== expected.amount ||
    amount.currency_code !== expected.currency
  ) {
    throw new Error(
      "Los datos de la orden de PayPal no coinciden con la compra."
    )
  }
  return { order, unit }
}

export function paypalCapture(
  value: unknown,
  expected: {
    orderId: string
    purchaseId: string
    amount: string
    currency: string
  }
) {
  const { order, unit } = validatePayPalOrder(value, expected)
  if (order.status !== "COMPLETED") {
    throw new Error("La orden de PayPal no está completada.")
  }
  const payments = record(unit.payments)
  if (!Array.isArray(payments.captures) || payments.captures.length !== 1) {
    throw new Error("La captura de PayPal es inválida.")
  }
  const capture = record(payments.captures[0])
  const capturedAmount = record(capture.amount)
  if (
    typeof capture.id !== "string" ||
    !capture.id ||
    capture.status !== "COMPLETED" ||
    capturedAmount.value !== expected.amount ||
    capturedAmount.currency_code !== expected.currency
  ) {
    throw new Error("El pago de PayPal no coincide con la compra.")
  }
  return capture.id
}
