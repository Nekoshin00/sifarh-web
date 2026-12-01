import { useEffect, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import {
  completePayPalOrder,
  createPayPalOrder,
  getPayPalConfig,
} from "@/utils/paypal"
import { getSupabaseClient } from "@/utils/supabase"

type PayPalButtons = {
  render: (element: HTMLElement) => Promise<void>
  close: () => Promise<void>
}

declare global {
  interface Window {
    paypal?: {
      Buttons: (options: {
        createOrder: () => Promise<string>
        onApprove: () => Promise<void>
        onCancel: () => void
        onError: (error: unknown) => void
      }) => PayPalButtons
    }
  }
}

async function sessionToken() {
  const { data, error } = await getSupabaseClient().auth.getSession()
  if (error) throw error
  if (!data.session) throw new Error("Inicia sesión antes de pagar.")
  return data.session.access_token
}

export function PayPalCheckout() {
  const container = useRef<HTMLDivElement>(null)
  const [config, setConfig] = useState<{ clientId: string } | null>(null)
  const [loading, setLoading] = useState(true)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    getPayPalConfig()
      .then(async (value) => {
        if (value) {
          const { data, error: sessionError } =
            await getSupabaseClient().auth.getSession()
          if (sessionError) throw sessionError
          if (data.session) {
            const result = await completePayPalOrder({
              data: { accessToken: data.session.access_token },
            })
            if (result.completed) {
              window.location.href = "/downloads"
              return
            }
          }
        }
        if (active) setConfig(value)
      })
      .catch((cause: unknown) => {
        if (active)
          setError(
            cause instanceof Error ? cause.message : "No se pudo cargar PayPal."
          )
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    if (!config || !container.current) return
    let active = true
    let buttons: PayPalButtons | undefined
    const script = document.createElement("script")
    const url = new URL("https://www.paypal.com/sdk/js")
    url.searchParams.set("client-id", config.clientId)
    url.searchParams.set("currency", "USD")
    url.searchParams.set("intent", "capture")
    script.src = url.toString()
    script.async = true
    script.onerror = () => {
      if (active) setError("No se pudo cargar el botón de PayPal.")
    }
    script.onload = () => {
      if (!active || !container.current || !window.paypal) return
      buttons = window.paypal.Buttons({
        createOrder: async () => {
          setError(null)
          return createPayPalOrder({
            data: { accessToken: await sessionToken() },
          })
        },
        onApprove: async () => {
          setError(null)
          const result = await completePayPalOrder({
            data: { accessToken: await sessionToken() },
          })
          if (!result.completed)
            throw new Error(
              "El pago aún no está completado. Verifica tu compra."
            )
          window.location.href = "/downloads"
        },
        onCancel: () =>
          setError("El pago no se completó. Puedes intentarlo de nuevo."),
        onError: (cause) =>
          setError(
            cause instanceof Error
              ? cause.message
              : "No se pudo completar el pago con PayPal."
          ),
      })
      buttons.render(container.current).catch((cause: unknown) => {
        if (active)
          setError(
            cause instanceof Error
              ? cause.message
              : "No se pudo mostrar PayPal."
          )
      })
    }
    document.head.appendChild(script)
    return () => {
      active = false
      script.remove()
      if (buttons)
        void buttons
          .close()
          .catch((cause: unknown) =>
            console.error("No se pudo cerrar PayPal:", cause)
          )
    }
  }, [config])

  async function checkPurchase() {
    setChecking(true)
    setError(null)
    try {
      const result = await completePayPalOrder({
        data: { accessToken: await sessionToken() },
      })
      if (result.completed) {
        window.location.href = "/downloads"
      } else {
        setError("No hay ningún pago aprobado pendiente de activar.")
      }
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "No se pudo verificar la compra."
      )
    } finally {
      setChecking(false)
    }
  }

  if (loading)
    return (
      <p className="text-sm text-slate-600">Cargando opciones de pago...</p>
    )
  if (!config)
    return (
      <p className="text-sm text-slate-600">
        {error ?? "El pago en línea todavía no está disponible."}
      </p>
    )

  return (
    <div className="space-y-3">
      <p className="text-sm font-semibold text-slate-900">PayPal · 0,10 USD</p>
      <p className="text-xs text-slate-600">
        <a
          href="/login?next=shopping"
          className="font-medium text-teal-700 underline"
        >
          Inicia sesión
        </a>{" "}
        antes de pagar. Se realizará un cobro real.
      </p>
      <div ref={container} />
      <Button
        type="button"
        variant="outline"
        className="w-full"
        disabled={checking}
        onClick={checkPurchase}
      >
        {checking ? "Verificando..." : "Verificar una compra pendiente"}
      </Button>
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
