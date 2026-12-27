-- Recetas de cocina familiares · base de datos en Supabase
-- Ejecutar una sola vez en Supabase → SQL Editor → New query → Run.
-- No hace falta clave: cualquiera con el enlace puede añadir recetas, y los cambios y borrados esperan tu aprobación.

-- Se puede volver a ejecutar entero sin perder nada (por ejemplo, al actualizar la web).

-- 1. Recetas nuevas y cambios a las del libro (las del libro están en recetas.json).
create table if not exists public.recetas (
  id          text primary key,
  datos       jsonb not null,
  borrada     boolean not null default false,
  creada      timestamptz not null default now(),
  actualizada timestamptz not null default now()
);
alter table public.recetas enable row level security;  -- sin políticas: solo se accede con las funciones de abajo

-- 2. Clave de la familia: vacía = no se pide (lo normal). Si algún día se quiere una, la web la pedirá sola.
create table if not exists public.recetas_ajustes (clave text primary key, valor text not null);
alter table public.recetas_ajustes enable row level security;
insert into public.recetas_ajustes (clave, valor) values ('clave_familia', '')
  on conflict (clave) do nothing;
-- Para poner una clave:   update public.recetas_ajustes set valor = 'la-clave' where clave = 'clave_familia';
-- Para quitarla otra vez: update public.recetas_ajustes set valor = '' where clave = 'clave_familia';

create or replace function public.recetas_clave_ok(p_clave text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from recetas_ajustes where clave = 'clave_familia' and (valor = '' or valor = coalesce(p_clave, '')));
$$;

-- Leer: cualquiera con el enlace.
create or replace function public.listar_recetas() returns setof public.recetas
language sql stable security definer set search_path = public as $$
  select * from recetas order by creada;
$$;

create or replace function public.comprobar_clave_recetas(p_clave text) returns boolean
language sql stable security definer set search_path = public as $$
  select recetas_clave_ok(p_clave);
$$;

-- 3. Ids de las recetas del libro (para saber que existen aunque no estén en la tabla).
create table if not exists public.recetas_libro (id text primary key);
alter table public.recetas_libro enable row level security;
insert into public.recetas_libro (id) values
  ('albondigas-de-mama'),
  ('alcachofas-con-limon-de-la-abuela-concha'),
  ('all-cremat'),
  ('almejas-de-la-abuela-nachi'),
  ('arroz-blanco-olla-rapida'),
  ('arroz-con-acelgas'),
  ('bacalao-a-la-riojana'),
  ('bacalao-dourada'),
  ('bacalao-con-salsa-verde-y-almejas'),
  ('bacalao-skrei-con-tomate'),
  ('berenjenas-rellenas'),
  ('bicocho-1-2-3'),
  ('caballa-a-la-parrilla-con-aceitunas-verdes-apio-y-salsa-de-p'),
  ('calamares-en-aceite'),
  ('calamares-en-su-tinta'),
  ('callos-con-garbanzos-o-menudo-gaditano'),
  ('canelones-de-atun-de-mama'),
  ('chipirones-encebollados'),
  ('codillo-cocido-al-estilo-aleman'),
  ('coliflor'),
  ('crema-de-alcachofas-y-espinacas'),
  ('ensalada-de-espinacas-queso-pasas-y-pinones'),
  ('ensalada-de-melocoton-y-jamon-serrano-con-salsa-de-agua-de-a'),
  ('esparragos-trigueros-de-la-abuela-concha'),
  ('gazpacho-perez-de-los-cobos'),
  ('huevos-fritos-con-pimenton'),
  ('huevos-benedict-new-york-style'),
  ('huevos-rellenos-con-bechamel-o-mayonesa'),
  ('jibia-o-sepia-a-la-plancha'),
  ('judias-con-almejas'),
  ('judias-o-lentejas-con-verduras-en-olla-rapida'),
  ('lomo-de-cerdo-al-horno-con-mostaza-y-miel'),
  ('merluza-al-horno-con-mayonesa'),
  ('migas-de-harina-de-trigo-en-microondas'),
  ('naranjas-con-aceite-de-oliva-miel-y-hierbabuena'),
  ('ossobuco'),
  ('paella-de-calamares-en-olla-rapida'),
  ('paletilla-o-pata-de-cordero-al-horno-estilo-castellano'),
  ('pasta-con-anchoas-y-rucula'),
  ('pencas-de-acelgas-rellenas-de-jamon-y-queso'),
  ('perdices-o-codornices-en-escabeche'),
  ('pescado-al-horno-con-patatas'),
  ('pescado-en-blanco'),
  ('picos'),
  ('potaje-de-hinojos'),
  ('potaje-de-vigilia-en-olla-rapida'),
  ('pure-de-dos-pisos'),
  ('rabo-de-toro'),
  ('sopaconsome'),
  ('sopa-de-huevo-frito'),
  ('steak-tartar'),
  ('tarta-de-manzana'),
  ('zarangollo')
on conflict (id) do nothing;

create or replace function public.recetas_existe(p_id text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from recetas where id = p_id and not borrada) or exists (select 1 from recetas_libro where id = p_id);
$$;

-- Añadir una receta nueva: se publica directamente (como mucho 20 por hora, para que nadie pueda llenarla de basura).
-- (Para cambiar o borrar una que ya existe hay que usar proponer_cambio: pasa por revisión.)
drop function if exists public.guardar_receta(text, text, jsonb);
create or replace function public.guardar_receta(p_clave text, p_id text, p_datos jsonb) returns public.recetas
language plpgsql security definer set search_path = public as $$
declare r recetas;
begin
  if not recetas_clave_ok(p_clave) then raise exception 'clave incorrecta' using errcode = '28000'; end if;
  if p_id is null or p_id !~ '^[a-z0-9-]{2,120}$' then raise exception 'id no válido'; end if;
  if coalesce(length(p_datos->>'titulo'), 0) = 0 then raise exception 'falta el título'; end if;
  if jsonb_array_length(coalesce(p_datos->'fotos', '[]'::jsonb)) = 0 then raise exception 'falta la foto'; end if;
  if recetas_existe(p_id) then raise exception 'ya existe una receta con ese id' using errcode = '23505'; end if;
  if (select count(*) from recetas where creada > now() - interval '1 hour') >= 20 then
    raise exception 'demasiadas recetas seguidas; prueba más tarde';
  end if;
  insert into recetas (id, datos) values (p_id, p_datos)
    on conflict (id) do update set datos = excluded.datos, borrada = false, creada = now(), actualizada = now()
    returning * into r;
  return r;
end $$;

-- La versión anterior de la web borraba directamente: ya no.
drop function if exists public.borrar_receta(text, text);

-- 4. Cambios y borrados pendientes de aprobar. Cada uno lleva un código secreto que solo va en el correo de aviso.
create table if not exists public.recetas_cambios (
  id         uuid primary key default gen_random_uuid(),
  receta_id  text not null,
  accion     text not null check (accion in ('editar', 'borrar')),
  datos      jsonb,
  quien      text not null,
  nota       text,
  token      text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  estado     text not null default 'pendiente' check (estado in ('pendiente', 'aprobado', 'rechazado')),
  avisado    boolean not null default false,
  creado     timestamptz not null default now(),
  resuelto   timestamptz
);
alter table public.recetas_cambios enable row level security;  -- sin políticas: solo con las funciones de abajo

create or replace function public.proponer_cambio(p_clave text, p_id text, p_accion text, p_datos jsonb, p_quien text, p_nota text)
returns uuid
language plpgsql security definer set search_path = public as $$
declare nuevo uuid;
begin
  if not recetas_clave_ok(p_clave) then raise exception 'clave incorrecta' using errcode = '28000'; end if;
  if not recetas_existe(p_id) then raise exception 'esa receta no existe'; end if;
  if p_accion not in ('editar', 'borrar') then raise exception 'acción no válida'; end if;
  if coalesce(length(trim(p_quien)), 0) = 0 then raise exception 'falta quién hace el cambio'; end if;
  if p_accion = 'editar' then
    if coalesce(length(p_datos->>'titulo'), 0) = 0 then raise exception 'falta el título'; end if;
    if jsonb_array_length(coalesce(p_datos->'fotos', '[]'::jsonb)) = 0 then raise exception 'falta la foto'; end if;
  end if;
  if (select count(*) from recetas_cambios where estado = 'pendiente' and creado > now() - interval '1 hour') >= 30 then
    raise exception 'demasiados cambios seguidos; prueba más tarde';
  end if;
  insert into recetas_cambios (receta_id, accion, datos, quien, nota)
    values (p_id, p_accion, case when p_accion = 'editar' then p_datos end, left(trim(p_quien), 80), left(nullif(trim(p_nota), ''), 1000))
    returning id into nuevo;
  return nuevo;
end $$;

-- Qué recetas tienen algún cambio esperando (solo los ids, para avisar en la web).
create or replace function public.cambios_pendientes() returns setof text
language sql stable security definer set search_path = public as $$
  select distinct receta_id from recetas_cambios where estado = 'pendiente';
$$;

-- Ver un cambio: solo con el código del correo.
create or replace function public.ver_cambio(p_id uuid, p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', id, 'receta_id', receta_id, 'accion', accion, 'datos', datos, 'quien', quien, 'nota', nota,
                            'estado', estado, 'creado', creado, 'resuelto', resuelto)
  from recetas_cambios where id = p_id and token = p_token;
$$;

-- Aprobar o rechazar: solo con el código del correo.
create or replace function public.resolver_cambio(p_id uuid, p_token text, p_aprobar boolean) returns text
language plpgsql security definer set search_path = public as $$
declare c recetas_cambios;
begin
  select * into c from recetas_cambios where id = p_id and token = p_token for update;
  if not found then raise exception 'código no válido' using errcode = '28000'; end if;
  if c.estado <> 'pendiente' then return c.estado; end if;
  if p_aprobar then
    if c.accion = 'editar' then
      insert into recetas (id, datos) values (c.receta_id, c.datos)
        on conflict (id) do update set datos = excluded.datos, borrada = false, actualizada = now();
    else
      insert into recetas (id, datos, borrada) values (c.receta_id, '{}'::jsonb, true)
        on conflict (id) do update set borrada = true, actualizada = now();
    end if;
  end if;
  update recetas_cambios set estado = case when p_aprobar then 'aprobado' else 'rechazado' end, resuelto = now() where id = c.id;
  return case when p_aprobar then 'aprobado' else 'rechazado' end;
end $$;

revoke all on function public.recetas_clave_ok(text) from public, anon, authenticated;
revoke all on function public.recetas_existe(text) from public, anon, authenticated;
grant execute on function public.listar_recetas() to anon, authenticated;
grant execute on function public.comprobar_clave_recetas(text) to anon, authenticated;
grant execute on function public.guardar_receta(text, text, jsonb) to anon, authenticated;
grant execute on function public.proponer_cambio(text, text, text, jsonb, text, text) to anon, authenticated;
grant execute on function public.cambios_pendientes() to anon, authenticated;
grant execute on function public.ver_cambio(uuid, text) to anon, authenticated;
grant execute on function public.resolver_cambio(uuid, text, boolean) to anon, authenticated;
-- La función que manda el correo (avisar-cambio) lee las recetas y marca los cambios como avisados.
grant select on public.recetas to service_role;
grant select, update on public.recetas_cambios to service_role;

-- 5. Fotos: carpeta pública "recetas" en Storage (máx. 8 MB, solo imágenes).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('recetas', 'recetas', true, 8388608, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "recetas: subir fotos" on storage.objects;
create policy "recetas: subir fotos" on storage.objects
  for insert to anon, authenticated with check (bucket_id = 'recetas');

-- ---------- Estadísticas (solo las ve quien tiene la clave de estadísticas) ----------
-- Solo se guarda cuántas veces pasa cada cosa cada día: ni IP, ni nombres, ni cookies.
create table if not exists public.recetas_visitas (
  dia date not null default (now() at time zone 'Europe/Madrid')::date,
  tipo text not null,
  ref text not null default '',
  n integer not null default 0,
  primary key (dia, tipo, ref)
);
alter table public.recetas_visitas enable row level security;  -- sin políticas: solo con las funciones de abajo

create or replace function public.contar_visita(p_tipo text, p_ref text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_tipo not in ('visita', 'receta', 'compra-anadir', 'compra-ver', 'compra-compartir', 'mercadona-buscar',
                    'libro-ver', 'libro-pdf', 'libro-imprimir', 'compartir', 'imprimir', 'cocinar', 'buscar', 'receta-nueva')
     or coalesce(p_ref, '') !~ '^[a-z0-9-]{0,80}$' then
    return;
  end if;
  insert into recetas_visitas as v (dia, tipo, ref, n)
    values ((now() at time zone 'Europe/Madrid')::date, p_tipo, coalesce(p_ref, ''), 1)
    on conflict (dia, tipo, ref) do update set n = v.n + 1;
end $$;

-- La clave se guarda cifrada (su huella sha256), nunca tal cual.
create or replace function public.ver_estadisticas(p_clave text, p_dias integer) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare desde date := (now() at time zone 'Europe/Madrid')::date - greatest(1, least(coalesce(p_dias, 30), 3660)) + 1;
begin
  if not exists (select 1 from recetas_ajustes where clave = 'clave_estadisticas'
                 and valor <> '' and valor = encode(sha256(convert_to(coalesce(p_clave, ''), 'UTF8')), 'hex')) then
    return null;
  end if;
  return jsonb_build_object(
    'desde', desde,
    'hoy', (now() at time zone 'Europe/Madrid')::date,
    'filas', coalesce((select jsonb_agg(jsonb_build_object('d', dia, 't', tipo, 'r', ref, 'n', n) order by dia)
                       from recetas_visitas where dia >= desde), '[]'::jsonb),
    'primer_dia', (select min(dia) from recetas_visitas),
    'recetas_anadidas', (select count(*) from recetas r where not r.borrada and not exists (select 1 from recetas_libro l where l.id = r.id)),
    'anadidas_periodo', (select count(*) from recetas r where not r.borrada and r.creada >= desde and not exists (select 1 from recetas_libro l where l.id = r.id)),
    'cambios_pendientes', (select count(*) from recetas_cambios where estado = 'pendiente')
  );
end $$;

revoke all on function public.contar_visita(text, text) from public;
revoke all on function public.ver_estadisticas(text, integer) from public;
grant execute on function public.contar_visita(text, text) to anon, authenticated;
grant execute on function public.ver_estadisticas(text, integer) to anon, authenticated;
-- Para poner o cambiar la clave de estadísticas (se guarda su huella, no la clave):
--   insert into public.recetas_ajustes (clave, valor) values ('clave_estadisticas', encode(sha256(convert_to('LA-CLAVE', 'UTF8')), 'hex'))
--   on conflict (clave) do update set valor = excluded.valor;
