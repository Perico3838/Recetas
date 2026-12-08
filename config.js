/* Conexión con Supabase (Project Settings → API).
   La clave "publishable"/"anon" está pensada para ir en páginas públicas: solo permite lo que dejan las funciones de recetas.sql.
   Si url o anonKey se dejan vacíos, la web funciona en modo prueba (lo nuevo solo se guarda en este navegador). */
window.RECETAS_CONFIG = {
  url: 'https://oxubssfhfsuoidhajldj.supabase.co',
  anonKey: 'sb_publishable_ASkAlNhv0dyQj-LGbaX54g_przLDLVn',
  bucket: 'recetas',
  funcionReescribir: 'reescribir-receta',
  funcionAvisar: 'avisar-cambio'
};
