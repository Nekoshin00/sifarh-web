begin;

do $$
declare
  v_user_id uuid;
  v_product_id uuid;
  v_purchase_id uuid;
  v_key text;
  v_rejected boolean := false;
  v_order_id text := 'test-order-' || gen_random_uuid()::text;
  v_capture_id text := 'test-capture-' || gen_random_uuid()::text;
begin
  if has_function_privilege('anon', 'public.complete_paypal_purchase(uuid,uuid,text,text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.complete_paypal_purchase(uuid,uuid,text,text)', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.complete_paypal_purchase(uuid,uuid,text,text)', 'EXECUTE') then
    raise exception 'Permisos incorrectos para completar compras de PayPal.';
  end if;

  select u.id into v_user_id from auth.users u
  where not exists (
    select 1 from public.purchases p
    where p.user_id = u.id and p.payment_provider = 'paypal' and p.status = 'pending'
  ) limit 1;
  if v_user_id is null then
    raise exception 'La prueba requiere un usuario sin una compra pendiente de PayPal.';
  end if;
  select id into v_product_id from public.products where slug = 'sifarh';
  insert into public.purchases (
    user_id, product_id, status, amount_cents, currency, payment_provider, provider_checkout_id
  ) values (v_user_id, v_product_id, 'pending', 10, 'USD', 'paypal', v_order_id)
  returning id into v_purchase_id;

  begin
    perform public.complete_paypal_purchase(v_purchase_id, gen_random_uuid(), v_order_id, v_capture_id);
  exception when raise_exception then
    v_rejected := true;
  end;
  if not v_rejected then
    raise exception 'Se aceptó una compra de otra cuenta.';
  end if;

  perform public.complete_paypal_purchase(v_purchase_id, v_user_id, v_order_id, v_capture_id);
  if public.complete_paypal_purchase(v_purchase_id, v_user_id, v_order_id, v_capture_id) <> v_purchase_id then
    raise exception 'La activación de PayPal no es idempotente.';
  end if;
  if not exists (
    select 1 from public.purchases p join public.licenses l on l.purchase_id = p.id
    where p.id = v_purchase_id and p.user_id = v_user_id
      and p.status = 'paid' and p.provider_payment_id = v_capture_id and l.status = 'active'
  ) then
    raise exception 'La compra o la licencia no se registró correctamente.';
  end if;

  select extensions.pgp_sym_decrypt(
    decode(l.encrypted_key, 'base64'),
    (select decrypted_secret from vault.decrypted_secrets where name = 'license_encryption_key')
  ) into v_key from public.licenses l where l.purchase_id = v_purchase_id;
  if not public.verify_license(v_key) then
    raise exception 'La licencia de PayPal no se puede verificar.';
  end if;
end;
$$;

rollback;
