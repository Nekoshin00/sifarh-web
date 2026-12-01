import { createServerFn } from "@tanstack/react-start"
import type { Database } from "@/types/database.types"
import {
  paypalCapture,
  paypalOrder,
  validatePayPalOrder,
} from "@/utils/paypal-validation"

function isEnabled() {
  return import.meta.env.PROD && process.env.PAYPAL_CHECKOUT_ENABLED === "true"
}

function validateInput(input: unknown) {
  if (
    typeof input !== "object" ||
    input === null ||
    !("accessToken" in input) ||
    typeof input.accessToken !== "string" ||
    !input.accessToken
  ) {
    throw new Error("Debes iniciar sesión para pagar.")
  }
  return { accessToken: input.accessToken }
}

async function authenticatedClient(accessToken: string) {
  if (!isEnabled()) throw new Error("El pago con PayPal no está habilitado.")
  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SECRET_KEY
  if (!url || !key) throw new Error("El servidor de pagos no está configurado.")
  const { createClient } = await import("@supabase/supabase-js")
  const supabase = createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data, error } = await supabase.auth.getUser(accessToken)
  if (error) throw new Error("Debes iniciar sesión para pagar.")
  return { supabase, userId: data.user.id }
}

async function paypalRequest(
  path: string,
  method: "GET" | "POST",
  body?: object,
  requestId?: string
) {
  const clientId = process.env.PAYPAL_CLIENT_ID
  const secret = process.env.PAYPAL_CLIENT_SECRET
  if (!clientId || !secret) throw new Error("PayPal no está configurado.")

  const tokenResponse = await fetch(
    "https://api-m.paypal.com/v1/oauth2/token",
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    }
  )
  if (!tokenResponse.ok) {
    console.error("Error de autenticación de PayPal:", tokenResponse.status)
    throw new Error("No se pudo autenticar con PayPal.")
  }
  const token: unknown = await tokenResponse.json()
  if (
    typeof token !== "object" ||
    token === null ||
    !("access_token" in token) ||
    typeof token.access_token !== "string"
  ) {
    throw new Error("PayPal devolvió un token inválido.")
  }
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token.access_token}`,
    "Content-Type": "application/json",
    Prefer: "return=representation",
  }
  if (requestId) headers["PayPal-Request-Id"] = requestId
  const response = await fetch(`https://api-m.paypal.com${path}`, {
    method,
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  if (!response.ok) {
    console.error("Error de PayPal:", method, path, response.status)
    throw new Error(
      "No se pudo completar la operación con PayPal. Inténtalo nuevamente."
    )
  }
  const result: unknown = await response.json()
  return result
}

export const getPayPalConfig = createServerFn({ method: "GET" }).handler(() => {
  if (!isEnabled()) return null
  const clientId = process.env.PAYPAL_CLIENT_ID
  if (
    !clientId ||
    !process.env.PAYPAL_CLIENT_SECRET ||
    !process.env.SUPABASE_SECRET_KEY
  ) {
    throw new Error("El pago con PayPal no está configurado correctamente.")
  }
  return { clientId }
})

export const createPayPalOrder = createServerFn({ method: "POST" })
  .validator(validateInput)
  .handler(async ({ data }) => {
    const { supabase, userId } = await authenticatedClient(data.accessToken)
    const { data: product, error: productError } = await supabase
      .from("products")
      .select("id, amount_cents, currency")
      .eq("slug", "sifarh")
      .eq("active", true)
      .single()
    if (productError) throw new Error("El producto no está disponible.")
    if (product.amount_cents !== 10 || product.currency !== "USD") {
      throw new Error("El precio de prueba de PayPal no está configurado.")
    }

    const pending = await supabase
      .from("purchases")
      .select("*")
      .eq("user_id", userId)
      .eq("payment_provider", "paypal")
      .eq("status", "pending")
      .maybeSingle()
    if (pending.error)
      throw new Error("No se pudo consultar la compra pendiente.")
    let purchase = pending.data
    if (!purchase) {
      const inserted = await supabase
        .from("purchases")
        .insert({
          user_id: userId,
          product_id: product.id,
          payment_provider: "paypal",
          amount_cents: product.amount_cents,
          currency: product.currency,
        })
        .select()
        .single()
      if (inserted.error?.code === "23505") {
        const existing = await supabase
          .from("purchases")
          .select("*")
          .eq("user_id", userId)
          .eq("payment_provider", "paypal")
          .eq("status", "pending")
          .single()
        if (existing.error)
          throw new Error("No se pudo consultar la compra pendiente.")
        purchase = existing.data
      } else {
        if (inserted.error) throw new Error("No se pudo crear la compra.")
        purchase = inserted.data
      }
    }
    if (purchase.amount_cents !== 10 || purchase.currency !== "USD") {
      throw new Error("El importe de la compra pendiente no es válido.")
    }
    if (purchase.provider_checkout_id) return purchase.provider_checkout_id

    const response = await paypalRequest(
      "/v2/checkout/orders",
      "POST",
      {
        intent: "CAPTURE",
        purchase_units: [
          {
            custom_id: purchase.id,
            amount: { currency_code: purchase.currency, value: "0.10" },
          },
        ],
      },
      `create-${purchase.id}`
    )
    const order = paypalOrder(response)
    const updated = await supabase
      .from("purchases")
      .update({ provider_checkout_id: order.id })
      .eq("id", purchase.id)
      .eq("user_id", userId)
      .eq("status", "pending")
    if (updated.error) throw new Error("No se pudo guardar la orden de PayPal.")
    return order.id
  })

export const completePayPalOrder = createServerFn({ method: "POST" })
  .validator(validateInput)
  .handler(async ({ data }) => {
    const { supabase, userId } = await authenticatedClient(data.accessToken)
    const { data: purchase, error } = await supabase
      .from("purchases")
      .select("*")
      .eq("user_id", userId)
      .eq("payment_provider", "paypal")
      .eq("status", "pending")
      .maybeSingle()
    if (error) throw new Error("No se pudo consultar la compra pendiente.")
    if (!purchase?.provider_checkout_id) return { completed: false }
    if (purchase.amount_cents !== 10 || purchase.currency !== "USD") {
      throw new Error("El importe de la compra pendiente no es válido.")
    }

    const path = `/v2/checkout/orders/${encodeURIComponent(purchase.provider_checkout_id)}`
    let response = await paypalRequest(path, "GET")
    const order = paypalOrder(response)
    if (order.id !== purchase.provider_checkout_id) {
      throw new Error("La orden de PayPal no coincide con la compra.")
    }
    const expected = {
      orderId: purchase.provider_checkout_id,
      purchaseId: purchase.id,
      amount: "0.10",
      currency: "USD",
    }
    if (order.status === "APPROVED") {
      validatePayPalOrder(response, expected)
      await paypalRequest(
        `${path}/capture`,
        "POST",
        {},
        `capture-${purchase.id}`
      )
      response = await paypalRequest(path, "GET")
    } else if (order.status !== "COMPLETED") {
      if (order.status === "VOIDED") {
        const result = await supabase
          .from("purchases")
          .update({ status: "cancelled" })
          .eq("id", purchase.id)
          .eq("status", "pending")
        if (result.error)
          throw new Error("No se pudo cancelar la orden vencida.")
      }
      return { completed: false }
    }

    const captureId = paypalCapture(response, expected)
    const { error: completionError } = await supabase.rpc(
      "complete_paypal_purchase",
      {
        p_purchase_id: purchase.id,
        p_user_id: userId,
        p_order_id: purchase.provider_checkout_id,
        p_capture_id: captureId,
      }
    )
    if (completionError) {
      console.error(
        "No se pudo registrar la compra de PayPal:",
        completionError.message
      )
      throw new Error(
        "PayPal recibió el pago, pero no se pudo activar la licencia. Vuelve a verificar tu compra."
      )
    }
    return { completed: true }
  })
