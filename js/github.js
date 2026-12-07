/* =========================================================
   github.js
   Comunicación con la API de GitHub (Contents API):
     GET  /repos/{usuario}/{repo}/contents/{ruta}?ref={rama}  → leer
     PUT  /repos/{usuario}/{repo}/contents/{ruta}             → escribir (commit)

   Reglas:
   - SIEMPRE se lee por la API y con cache: 'no-store'. Nunca con una
     ruta relativa ni desde la URL de Pages, porque Pages puede tardar
     minutos en actualizarse y mostraría datos viejos.
   - LEER: el repo es público, así que no hace falta token. Si hay
     token, se manda igual (sube el límite de 60 a 5000 lecturas/hora).
   - ESCRIBIR: necesita token con permiso "Contents: Read and write".
   ========================================================= */
var GitHub = (function () {
  'use strict';

  var API = 'https://api.github.com';

  /* ---------- Base64 con tildes y ñ ----------
     La API devuelve y recibe el contenido del archivo en base64.
     btoa/atob solo entienden caracteres de 1 byte, así que una "ñ"
     o una "á" (que en UTF-8 ocupan 2 bytes) los rompen.
     Solución: pasar el texto a bytes UTF-8 con TextEncoder antes de
     btoa, y al revés con TextDecoder después de atob. */
  function textoABase64(texto) {
    var bytes = new TextEncoder().encode(texto);
    var binario = '';
    var paso = 0x8000; // de a pedazos, para no pasar el límite de argumentos
    for (var i = 0; i < bytes.length; i += paso) {
      binario += String.fromCharCode.apply(null, bytes.subarray(i, i + paso));
    }
    return btoa(binario);
  }

  function base64ATexto(b64) {
    var binario = atob(String(b64).replace(/\s/g, '')); // GitHub corta el base64 en líneas
    var bytes = new Uint8Array(binario.length);
    for (var i = 0; i < binario.length; i++) bytes[i] = binario.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  /* ---------- Armado de la URL y los encabezados ---------- */
  function urlArchivo(cfg) {
    // Cada tramo de la ruta se codifica por separado para respetar las "/"
    var ruta = cfg.ruta.split('/').map(encodeURIComponent).join('/');
    return API + '/repos/' + encodeURIComponent(cfg.usuario) + '/' + encodeURIComponent(cfg.repo) + '/contents/' + ruta;
  }

  function encabezados(token, accept) {
    var h = {
      'Accept': accept || 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    };
    // Con token, se manda en TODAS las llamadas (lectura y escritura).
    if (token) h['Authorization'] = 'Bearer ' + token;
    return h;
  }

  /* ---------- Errores ---------- */
  function ErrorGitHub(status, mensaje) {
    this.status = status;
    this.mensaje = mensaje;
    this.message = mensaje;
  }

  // Traduce la respuesta HTTP a un mensaje claro para la persona.
  function errorDesdeRespuesta(resp, escribiendo) {
    var s = resp.status;
    if (s === 401) return new ErrorGitHub(401, 'Error 401: el token es inválido o venció. Cargá uno nuevo.');
    if (s === 403 || s === 429) {
      var sinCupo = resp.headers.get('x-ratelimit-remaining') === '0' || s === 429;
      if (sinCupo && !escribiendo) {
        return new ErrorGitHub(403, 'Error 403: se alcanzó el límite de lecturas de GitHub sin token (60 por hora). Probá en un rato.');
      }
      return new ErrorGitHub(403, 'Error 403: el token no tiene permiso de escritura en este repositorio. Revisá que tenga "Contents: Read and write" para este repo.');
    }
    if (s === 404) return new ErrorGitHub(404, 'Error 404: no se encontró el repositorio, la rama o el archivo. Revisá la configuración.');
    if (s === 409 || s === 422) {
      // 409: el sha que mandamos no es el actual. 422: el archivo ya existe y no mandamos sha.
      return new ErrorGitHub(409, 'El archivo cambió en el servidor desde que lo abriste. No se pisó nada y tus cambios siguen en este equipo. Tocá "Recargar desde el servidor" y después volvé a guardar.');
    }
    return new ErrorGitHub(s, 'GitHub respondió con un error (' + s + '). Probá de nuevo en un rato.');
  }

  function errorDeRed() {
    return new ErrorGitHub(0, 'Sin conexión con GitHub. Revisá internet: tus cambios siguen guardados en este equipo.');
  }

  // Normaliza cualquier error (de red, de GitHub o inesperado).
  function normalizarError(e) {
    if (e instanceof ErrorGitHub) return e;
    if (!navigator.onLine || e instanceof TypeError) return errorDeRed();
    return new ErrorGitHub(-1, 'Ocurrió un error inesperado: ' + (e && e.message ? e.message : e));
  }

  async function pedir(url, opciones) {
    try {
      return await fetch(url, opciones);
    } catch (e) {
      throw errorDeRed(); // fetch solo falla así cuando no hay conexión o se cortó
    }
  }

  /* ---------- LEER ----------
     Devuelve { existe, sha, datos }.
     El "sha" es la huella del archivo en esa versión. Lo guardamos para
     mandarlo en la próxima escritura: así GitHub sabe sobre qué versión
     estamos escribiendo y, si alguien lo cambió en el medio, responde 409
     en vez de pisar los datos. */
  async function leerArchivo(cfg, token) {
    if (!Almacen.configCompleta(cfg)) {
      throw new ErrorGitHub(404, 'No se pudo deducir el usuario y el repositorio desde la dirección de la página. Completalos en la configuración.');
    }
    var url = urlArchivo(cfg) + '?ref=' + encodeURIComponent(cfg.rama);
    var resp = await pedir(url, { headers: encabezados(token), cache: 'no-store' });

    if (resp.status === 404) return { existe: false, sha: null, datos: null }; // se crea en la primera subida
    if (!resp.ok) throw errorDesdeRespuesta(resp, false);

    var info = await resp.json();
    var texto;
    if (info.content && info.encoding === 'base64') {
      texto = base64ATexto(info.content);
    } else {
      // Archivos de más de 1 MB (por ejemplo, con muchas fotos): la API no manda
      // el contenido en base64, así que lo pedimos "en crudo" a la misma URL.
      var crudo = await pedir(url, { headers: encabezados(token, 'application/vnd.github.raw+json'), cache: 'no-store' });
      if (!crudo.ok) throw errorDesdeRespuesta(crudo, false);
      texto = await crudo.text();
    }

    // Limpieza: quita la marca BOM que agregan algunos editores (Bloc de notas)
    texto = String(texto || '').replace(/^﻿/, '');

    // Archivo vacío: se toma como "sin datos" pero se guarda su sha
    // para poder sobrescribirlo en la próxima subida.
    if (!texto.trim()) return { existe: true, sha: info.sha, datos: null };

    var datos;
    try { datos = JSON.parse(texto); } catch (e) {
      var errJson = new ErrorGitHub(-1, 'El archivo de datos en GitHub no es un JSON válido (' + e.message + '). Revisalo en el repositorio, en la rama "' + cfg.rama + '". Si guardás desde la página, se reemplaza por un archivo nuevo y correcto.');
      errJson.sha = info.sha; // permite reemplazar el archivo roto en la próxima subida
      throw errJson;
    }
    return { existe: true, sha: info.sha, datos: datos };
  }

  /* ---------- ESCRIBIR (genera un commit) ----------
     Manda el texto en base64, la rama y el sha de la última lectura.
     Si el archivo todavía no existe, se manda sin sha y GitHub lo crea.
     Devuelve el sha NUEVO, que hay que guardar para la próxima subida. */
  async function escribirArchivo(cfg, token, texto, sha, mensaje) {
    var cuerpo = { message: mensaje, content: textoABase64(texto), branch: cfg.rama };
    if (sha) cuerpo.sha = sha;

    var h = encabezados(token);
    h['Content-Type'] = 'application/json';
    var resp = await pedir(urlArchivo(cfg), { method: 'PUT', headers: h, body: JSON.stringify(cuerpo), cache: 'no-store' });
    if (!resp.ok) throw errorDesdeRespuesta(resp, true);

    var r = await resp.json();
    return r.content.sha;
  }

  // "Actualización de datos – AAAA-MM-DD HH:MM" (hora de este equipo)
  function mensajeCommit() {
    var d = new Date();
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return 'Actualización de datos – ' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  return {
    leerArchivo: leerArchivo,
    escribirArchivo: escribirArchivo,
    mensajeCommit: mensajeCommit,
    normalizarError: normalizarError,
    textoABase64: textoABase64,
    base64ATexto: base64ATexto
  };
})();
