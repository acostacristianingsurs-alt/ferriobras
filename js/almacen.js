/* =========================================================
   almacen.js
   Todo lo que se guarda en el localStorage de ESTE equipo:
   - la configuración (usuario, repo, rama, ruta)
   - el token de GitHub
   - el BORRADOR: los cambios que todavía no se subieron

   Importante: acá NUNCA se guarda la copia de los datos que
   vienen del servidor. Solo los cambios pendientes.
   ========================================================= */
var Almacen = (function () {
  'use strict';

  // Todas las páginas de USUARIO.github.io comparten el mismo localStorage,
  // aunque sean repositorios distintos. Por eso cada clave lleva un prefijo
  // con el primer tramo de la ruta (el nombre del repo) para no pisarse.
  var tramo = location.pathname.split('/').filter(Boolean)[0] || 'raiz';
  var PREFIJO = 'ferriobras:' + location.host + '/' + tramo + ':';

  function leer(clave) {
    try { return localStorage.getItem(PREFIJO + clave); } catch (e) { return null; }
  }
  // OJO: escribir puede lanzar un error si el navegador se queda sin espacio.
  function escribir(clave, valor) {
    localStorage.setItem(PREFIJO + clave, valor);
  }
  function borrar(clave) {
    try { localStorage.removeItem(PREFIJO + clave); } catch (e) { /* nada */ }
  }

  /* ---------- Configuración ---------- */

  // Deduce usuario y repo de la URL de GitHub Pages:
  //   https://USUARIO.github.io/REPOSITORIO/  →  { usuario, repo }
  // Si la página está en https://USUARIO.github.io/ (sitio de usuario),
  // el repositorio se llama "USUARIO.github.io".
  function deducirRepo() {
    var host = location.hostname.toLowerCase();
    var sufijo = '.github.io';
    if (host.slice(-sufijo.length) !== sufijo) return { usuario: '', repo: '' };
    var usuario = host.slice(0, -sufijo.length);
    var primero = location.pathname.split('/').filter(Boolean)[0];
    var repo = (primero && primero.indexOf('.') < 0) ? primero : host;
    return { usuario: usuario, repo: repo };
  }

  function leerConfig() {
    var deducida = deducirRepo();
    var guardada = {};
    try { guardada = JSON.parse(leer('config') || '{}') || {}; } catch (e) { guardada = {}; }
    return {
      usuario: guardada.usuario || deducida.usuario,
      repo: guardada.repo || deducida.repo,
      rama: guardada.rama || 'data',
      ruta: guardada.ruta || 'data/datos.json'
    };
  }

  function guardarConfig(c) {
    escribir('config', JSON.stringify({
      usuario: String(c.usuario || '').trim(),
      repo: String(c.repo || '').trim(),
      rama: String(c.rama || '').trim(),
      ruta: String(c.ruta || '').trim().replace(/^\/+/, '')
    }));
  }

  function configCompleta(c) {
    return !!(c && c.usuario && c.repo && c.rama && c.ruta);
  }

  /* ---------- Token ---------- */
  // El token nunca se escribe en el código, nunca se muestra completo
  // y nunca se imprime en la consola. Solo vive en este navegador.

  function leerToken() { return leer('token') || ''; }
  function guardarToken(t) { escribir('token', String(t).trim()); }
  function olvidarToken() { borrar('token'); }       // borra SOLO el token
  function tokenOculto(t) { return t ? '••••••••' + t.slice(-4) : ''; }

  /* ---------- Borrador (cambios sin subir) ---------- */
  // Formato del borrador:
  // {
  //   creado, modificado: fechas ISO
  //   empresa: { ...datos de la empresa } o null si no se tocaron
  //   productos: { idProducto: {producto completo} | null (= eliminado) }
  // }
  // Solo figuran los productos que cambiaste; el resto sale del servidor.

  function leerBorrador() {
    try {
      var b = JSON.parse(leer('borrador') || 'null');
      return (b && typeof b === 'object') ? b : null;
    } catch (e) { return null; }
  }
  function guardarBorrador(b) { escribir('borrador', JSON.stringify(b)); }
  function borrarBorrador() { borrar('borrador'); }

  return {
    deducirRepo: deducirRepo,
    leerConfig: leerConfig,
    guardarConfig: guardarConfig,
    configCompleta: configCompleta,
    leerToken: leerToken,
    guardarToken: guardarToken,
    olvidarToken: olvidarToken,
    tokenOculto: tokenOculto,
    leerBorrador: leerBorrador,
    guardarBorrador: guardarBorrador,
    borrarBorrador: borrarBorrador
  };
})();
