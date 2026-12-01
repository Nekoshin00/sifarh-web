update public.products
set amount_cents = 10, currency = 'USD'
where slug = 'sifarh';

create unique index purchases_one_pending_paypal_per_user_idx
  on public.purchases (user_id)
  where payment_provider = 'paypal' and status = 'pending';

create or replace function public.complete_paypal_purchase(
  p_purchase_id uuid,
  p_user_id uuid,
  p_order_id text,
  p_capture_id text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_purchase public.purchases%rowtype;
  v_key text;
  v_secret text;
begin
  if p_capture_id is null or p_capture_id = '' then
    raise exception 'Identificador de pago inválido.';
  end if;

  select * into v_purchase from public.purchases
  where id = p_purchase_id and user_id = p_user_id
    and payment_provider = 'paypal' and provider_checkout_id = p_order_id
  for update;
  if not found then
    raise exception 'Compra de PayPal no encontrada.';
  end if;

  if v_purchase.status = 'paid' and v_purchase.provider_payment_id = p_capture_id then
    return v_purchase.id;
  end if;
  if v_purchase.status <> 'pending' then
    raise exception 'La compra no está pendiente.';
  end if;

  select decrypted_secret into v_secret from vault.decrypted_secrets
  where name = 'license_encryption_key';
  if v_secret is null then
    raise exception 'El secreto de licencia no está configurado.';
  end if;

  update public.purchases
  set status = 'paid', provider_payment_id = p_capture_id, paid_at = now()
  where id = v_purchase.id;

  v_key := 'SIFARH-' || upper(encode(extensions.gen_random_bytes(8), 'hex'));
  v_key := substr(v_key, 1, 7) || substr(v_key, 8, 4) || '-' || substr(v_key, 12, 4)
           || '-' || substr(v_key, 16, 4) || '-' || substr(v_key, 20, 4);

  insert into public.licenses (purchase_id, user_id, encrypted_key, key_hash, key_last4)
  values (
    v_purchase.id, p_user_id,
    encode(extensions.pgp_sym_encrypt(v_key, v_secret), 'base64'),
    encode(extensions.digest(v_key, 'sha256'), 'hex'),
    right(v_key, 4)
  );
  return v_purchase.id;
end;
$$;

revoke all on function public.complete_paypal_purchase(uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.complete_paypal_purchase(uuid, uuid, text, text)
  to service_role;
