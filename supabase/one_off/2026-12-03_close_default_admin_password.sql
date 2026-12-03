-- ============================================================
-- РАЗОВЫЙ СКРИПТ (не часть 000_full_setup.sql).
--
-- Для баз, установленных ДО блока 090. Прежний 000_full_setup.sql сам
-- заводил администраторов с паролем, записанным в открытом файле
-- (Admin12345), и при каждом прогоне снова давал им роль admin. Пока такой
-- аккаунт входит с этим паролем, администратором может войти любой, кто
-- видел репозиторий. Блок 090 больше ничего не создаёт, но уже созданные
-- аккаунты не трогает: это делает этот скрипт, и только по вашей команде.
--
-- Аккаунты ищутся по паролю, а не по адресу: под подозрением любой, кто до
-- сих пор входит с Admin12345. Кто пароль сменил, в список не попадёт.
--
-- ПОРЯДОК.
--   1. Запустите 000_full_setup.sql целиком (блок 090).
--   2. Выполните ШАГ 1 -- он только показывает, ничего не меняет.
--   3. Список пуст -- всё в порядке, дальше ничего не нужно.
--   4. Убедитесь, что у вас есть СВОЙ администратор со своим паролем
--      (Настройки -> Сотрудники; или Authentication -> Users -> Add user и
--      select crm.promote_to_admin('ваш@email');). Шаг 2 сам это проверит и
--      остановится, если без этих аккаунтов не останется ни одного админа.
--   5. В ШАГЕ 2 впишите в v_expected число строк из шага 1 и выполните его.
--      Каждому аккаунту из списка: пароль заменяется случайным (его не знает
--      никто), вход блокируется на 100 лет, все его сеансы закрываются, роль
--      в программе снимается. Сам аккаунт НЕ удаляется -- записи, которые он
--      создавал, остаются со своим автором. Удалить его совсем можно потом
--      вручную: Authentication -> Users.
-- ============================================================

-- crypt() из pgcrypto: в Supabase он в схеме extensions.
set search_path = public, extensions;


-- ============ ШАГ 1. Кто ещё входит с известным паролем (только просмотр) ============
select u.email,
       coalesce(p.role, '— (нет роли)') as role,
       u.created_at,
       u.last_sign_in_at,
       u.banned_until
  from auth.users u
  left join crm.profiles p on p.id = u.id
 where u.encrypted_password like '$2%'
   and u.encrypted_password = crypt('Admin12345', u.encrypted_password)
 order by u.created_at;


-- ============ ШАГ 2. Закрыть эти аккаунты ============
do $close$
declare
  v_expected int := 0;  -- <- впишите число строк, которое показал шаг 1
  v_ids uuid[];
  v_n int;
  v_other_admins int;
begin
  select coalesce(array_agg(u.id), '{}') into v_ids
    from auth.users u
   where u.encrypted_password like '$2%'
     and u.encrypted_password = crypt('Admin12345', u.encrypted_password);
  v_n := coalesce(array_length(v_ids, 1), 0);

  if v_n = 0 then
    raise notice 'Аккаунтов с известным паролем нет -- делать ничего не нужно.';
    return;
  end if;
  if v_n <> v_expected then
    raise exception 'Сейчас таких аккаунтов %, а вписано %. Запустите шаг 1 ещё раз и впишите его число.', v_n, v_expected;
  end if;

  select count(*) into v_other_admins
    from crm.profiles p
   where p.role = 'admin' and p.id <> all (v_ids);
  if v_other_admins = 0 then
    raise exception 'Без этих аккаунтов не останется ни одного администратора. Сначала заведите своего: Authentication -> Users -> Add user, затем select crm.promote_to_admin(''ваш@email''); -- и повторите шаг 2.';
  end if;

  update auth.users
     set encrypted_password = crypt(encode(gen_random_bytes(32), 'hex'), gen_salt('bf')),
         banned_until = now() + interval '100 years',
         updated_at = now()
   where id = any (v_ids);

  -- Открытые сеансы: без этого уже вошедший сохранил бы доступ до истечения
  -- токена. В auth.refresh_tokens user_id -- текст.
  delete from auth.refresh_tokens where user_id = any (select x::text from unnest(v_ids) x);
  delete from auth.sessions where user_id = any (v_ids);

  -- Роль в программе: так же, как «Нет доступа» в Настройки -> Сотрудники.
  delete from crm.profiles where id = any (v_ids);

  raise notice 'Закрыто аккаунтов: %', v_n;
end
$close$;
