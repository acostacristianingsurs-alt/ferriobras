/* =========================================================
   app.js
   Lógica de la página: carga de datos, vista pública, modo
   edición y los DOS NIVELES DE GUARDADO:

   1) LOCAL (automático): cada cambio se guarda solo como borrador
      en el localStorage de este equipo. No genera commits.
   2) SERVIDOR (manual): solo el botón "Guardar (git)" sube los
      datos a GitHub y genera un commit. Ninguna otra acción lo hace.

   Lo que se ve en pantalla = datos del servidor + borrador encima.
   ========================================================= */
(function () {
  'use strict';

  /* ---------- Valores por defecto de la empresa ---------- */
  var EMPRESA_DEFECTO = {
    nombre: 'Ferriobras SRL',
    eslogan: 'Tu ferretería de barrio, en grande.',
    descripcion: '',
    direccion: 'Tehuelches 227',
    ciudad: 'Comodoro Rivadavia, Chubut',
    telefono: '',
    whatsapp: '',
    email: 'ferriobras.srl@hotmail.com',
    instagram: '',
    horarios: '',
    rubros: []
  };

  /* ---------- Estado de la aplicación ---------- */
  var S = {
    cfg: Almacen.leerConfig(),
    token: Almacen.leerToken(),
    servidor: { datos: null, sha: null, existe: false }, // lo último leído de GitHub (solo en memoria)
    borrador: null,          // cambios sin subir (también guardados en localStorage)
    datos: null,             // lo que se ve: servidor + borrador
    admin: false,
    subiendo: false,
    estado: null,            // { tipo, texto, conflicto } cuando hay algo puntual que mostrar
    ultimaSubida: null,
    errorCarga: null,
    filtro: 'Todos',
    busqueda: '',
    editandoId: null,
    fotoEnEdicion: ''
  };

  /* ---------- Utilidades ---------- */
  function $(sel, raiz) { return (raiz || document).querySelector(sel); }
  function $$(sel, raiz) { return Array.prototype.slice.call((raiz || document).querySelectorAll(sel)); }

  // Escapa el texto antes de meterlo en el HTML (evita inyección de código).
  function esc(v) {
    return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function texto(v) { return String(v === null || v === undefined ? '' : v).trim(); }
  function hhmm(d) { var p = function (n) { return (n < 10 ? '0' : '') + n; }; return p(d.getHours()) + ':' + p(d.getMinutes()); }
  function nuevoId() {
    if (window.crypto && crypto.randomUUID) return 'p-' + crypto.randomUUID().slice(0, 8);
    return 'p-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }
  function formatoPrecio(n) {
    return new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 }).format(n);
  }
  function tienePrecio(p) { return typeof p.precio === 'number' && isFinite(p.precio) && p.precio > 0; }
  function soloDigitos(v) { return String(v || '').replace(/\D/g, ''); }

  function toast(msg, tipo) {
    var t = document.createElement('div');
    t.className = 'toast ' + (tipo || '');
    t.textContent = msg;
    $('#toasts').appendChild(t);
    setTimeout(function () { t.remove(); }, tipo === 'error' ? 7000 : 4000);
  }

  // Diálogo propio de Sí/No (no usamos confirm() del navegador).
  function preguntar(op) {
    return new Promise(function (resolve) {
      var d = $('#dlgPregunta');
      var respuesta = false;
      $('#pregTitulo').textContent = op.titulo;
      $('#pregTexto').innerHTML = op.html;
      $('#pregSi').textContent = op.si || 'Aceptar';
      $('#pregNo').textContent = op.no || 'Cancelar';
      $('#pregSi').onclick = function () { respuesta = true; d.close(); };
      $('#pregNo').onclick = function () { d.close(); };
      d.onclose = function () { resolve(respuesta); };
      d.showModal();
    });
  }

  /* =========================================================
     DATOS: servidor + borrador
     ========================================================= */

  // Arma lo que se ve en pantalla: parte de lo leído del servidor y
  // le aplica encima los cambios del borrador. No modifica el original.
  function aplicarBorrador(base, b) {
    base = base || {};
    var datos = {
      empresa: Object.assign({}, EMPRESA_DEFECTO, base.empresa || {}),
      productos: Array.isArray(base.productos) ? base.productos.slice() : []
    };
    if (!b) return datos;

    if (b.empresa) datos.empresa = Object.assign({}, EMPRESA_DEFECTO, b.empresa);

    var cambios = b.productos || {};
    var enServidor = {};
    datos.productos.forEach(function (p) { enServidor[p.id] = true; });

    // Modificados y eliminados (null = eliminado)
    datos.productos = datos.productos
      .filter(function (p) { return cambios[p.id] !== null; })
      .map(function (p) { return cambios[p.id] || p; });

    // Nuevos: van primero, el último creado arriba de todo
    var nuevos = Object.keys(cambios)
      .filter(function (id) { return !enServidor[id] && cambios[id]; })
      .map(function (id) { return cambios[id]; })
      .reverse();
    datos.productos = nuevos.concat(datos.productos);
    return datos;
  }

  function recalcular() {
    S.datos = aplicarBorrador(S.servidor.datos, S.borrador);
  }

  // Lee el archivo desde GitHub (con o sin token) y guarda su sha.
  async function cargarDelServidor() {
    try {
      var r = await GitHub.leerArchivo(S.cfg, S.token);
      S.servidor = r.existe
        ? { datos: r.datos, sha: r.sha, existe: true }
        : { datos: null, sha: null, existe: false };
      S.errorCarga = r.existe ? null : 'noexiste';
      return true;
    } catch (e) {
      var err = GitHub.normalizarError(e);
      // Si el archivo existe pero está roto, guardamos su sha para poder reemplazarlo.
      S.servidor = { datos: null, sha: err.sha || null, existe: !!err.sha };
      S.errorCarga = err.mensaje;
      ponerEstado('error', err.mensaje);
      return false;
    }
  }

  // NIVEL 1 · LOCAL: registra un cambio en el borrador y lo guarda en
  // este equipo. No toca GitHub ni genera commits.
  function registrarCambio(modificar) {
    var b = S.borrador || { creado: new Date().toISOString(), empresa: null, productos: {} };
    modificar(b);
    b.modificado = new Date().toISOString();

    var vacio = !b.empresa && Object.keys(b.productos).length === 0;
    S.estado = null;
    try {
      if (vacio) { Almacen.borrarBorrador(); S.borrador = null; }
      else { Almacen.guardarBorrador(b); S.borrador = b; }
    } catch (e) {
      // El navegador se quedó sin espacio (por ejemplo, muchas fotos nuevas)
      S.borrador = b;
      ponerEstado('error', 'No entró en la memoria de este equipo. Subí ya los cambios con "Guardar (git)" para no perderlos.');
    }
    recalcular();
    renderTodo();
  }

  /* =========================================================
     NIVEL 2 · SERVIDOR: botón "Guardar (git)"
     Es el ÚNICO lugar de toda la página que genera un commit.
     ========================================================= */
  async function guardarGit() {
    if (S.subiendo) return;
    if (!S.borrador) { toast('No hay cambios para subir.'); return; }

    // Si falta algún dato de configuración o el token, se abre el panel.
    if (!Almacen.configCompleta(S.cfg) || !S.token) {
      var falta = !S.token ? 'Para subir a GitHub cargá tu token.' : 'No se pudo deducir el usuario y el repositorio. Completalos para poder subir.';
      abrirConfig(falta);
      return;
    }

    S.subiendo = true;
    ponerEstado('subiendo', 'Subiendo…');
    try {
      var datos = aplicarBorrador(S.servidor.datos, S.borrador);
      datos.actualizado = new Date().toISOString();
      var contenido = JSON.stringify(datos, null, 2);

      // Se manda el sha de la última lectura. Si el archivo cambió en el
      // servidor, GitHub responde 409 y no se pisa nada.
      var nuevoSha = await GitHub.escribirArchivo(S.cfg, S.token, contenido, S.servidor.sha, GitHub.mensajeCommit());

      // Éxito: actualizamos el sha, borramos el borrador local.
      S.servidor = { datos: datos, sha: nuevoSha, existe: true };
      S.errorCarga = null;
      S.borrador = null;
      Almacen.borrarBorrador();
      S.ultimaSubida = new Date();
      ponerEstado('subido', 'Subido a las ' + hhmm(S.ultimaSubida));
      toast('¡Listo! Los cambios ya están en GitHub. La página pública puede tardar unos segundos en mostrarlos.');
    } catch (e) {
      // Ante cualquier error, el borrador queda intacto en este equipo.
      var err = GitHub.normalizarError(e);
      ponerEstado('error', err.mensaje, err.status === 409);
      if (err.status === 401 || err.status === 403 || err.status === 404) abrirConfig(err.mensaje);
      else toast(err.mensaje, 'error');
    } finally {
      S.subiendo = false;
      recalcular();
      renderTodo();
    }
  }

  // Tras un 409: vuelve a leer el servidor (sha nuevo) y aplica el
  // borrador encima. Después se puede volver a tocar "Guardar (git)".
  async function recargarServidor() {
    S.estado = null;
    var ok = await cargarDelServidor();
    recalcular();
    renderTodo();
    if (ok) toast('Datos actualizados desde GitHub. Tus cambios pendientes siguen aplicados.');
  }

  /* =========================================================
     ESTADO VISIBLE
     ========================================================= */
  function ponerEstado(tipo, txt, conflicto) {
    S.estado = { tipo: tipo, texto: txt, conflicto: !!conflicto };
    renderBarra();
  }

  function estadoActual() {
    if (S.subiendo) return { tipo: 'subiendo', texto: 'Subiendo…' };
    if (S.estado && (S.estado.tipo === 'error' || S.estado.tipo === 'subido')) return S.estado;
    if (S.borrador) return { tipo: 'borrador', texto: 'Cambios guardados en este equipo' };
    if (!S.token) return { tipo: 'lectura', texto: 'Modo lectura' };
    return { tipo: 'aldia', texto: 'Sin cambios pendientes' };
  }

  /* =========================================================
     RENDER
     ========================================================= */
  function renderTodo() {
    renderBarra();
    renderEmpresa();
    renderRubros();
    renderDestacados();
    renderCatalogo();
  }

  function renderBarra() {
    document.body.classList.toggle('admin', S.admin);
    $('#barraAdmin').classList.toggle('oculto', !S.admin);
    if (!S.admin) return;

    var e = estadoActual();
    $('#estado').dataset.tipo = e.tipo;
    $('#estadoTexto').textContent = e.texto;
    $('#avisoLectura').classList.toggle('oculto', !!S.token);
    $('#btnOlvidar').classList.toggle('oculto', !S.token);
    $('#btnDescartar').classList.toggle('oculto', !S.borrador || S.subiendo);
    $('#btnRecargar').classList.toggle('oculto', !(e.tipo === 'error' && e.conflicto));

    var btn = $('#btnGit');
    btn.disabled = S.subiendo;
    btn.textContent = S.subiendo ? 'Subiendo…' : 'Guardar (git)';
    btn.classList.toggle('pendiente', !!S.borrador && !S.subiendo);

    // Tamaño aproximado del archivo (crece con las fotos)
    if (S.datos) {
      var kb = new Blob([JSON.stringify(S.datos)]).size / 1024;
      $('#tamanoDatos').textContent = '· datos: ' + (kb > 1024 ? (kb / 1024).toFixed(1) + ' MB' : Math.round(kb) + ' KB');
    }
    document.documentElement.style.setProperty('--alto-barra', $('#barraAdmin').offsetHeight + 'px');
  }

  function renderEmpresa() {
    var emp = S.datos.empresa;
    $$('[data-empresa]').forEach(function (el) {
      el.textContent = emp[el.dataset.empresa] || '';
    });
    document.title = emp.nombre + ' · Ferretería en ' + (emp.ciudad.split(',')[0] || 'Comodoro Rivadavia');
    $('#portadaLugar').textContent = 'Ferretería · ' + emp.ciudad;
    $('#pieLugar').textContent = [emp.direccion, emp.ciudad].filter(Boolean).join(', ');
    $('#anio').textContent = new Date().getFullYear();

    var lugar = [emp.direccion, emp.ciudad, 'Argentina'].filter(Boolean).join(', ');
    $('#comoLlegar').href = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(lugar);
    $('#mapa').innerHTML = '<iframe title="Mapa" loading="lazy" referrerpolicy="no-referrer-when-downgrade" src="https://www.google.com/maps?q=' + encodeURIComponent(lugar) + '&output=embed"></iframe>';

    // Si la descripción o los horarios están vacíos, se ocultan sus bloques
    $('.seccion-nosotros').classList.toggle('oculto', !emp.descripcion && !emp.horarios);
    $('.tarjeta-horarios').classList.toggle('oculto', !emp.horarios);

    // WhatsApp general
    var wsp = soloDigitos(emp.whatsapp);
    ['#wspCabecera', '#wspFlotante'].forEach(function (sel) {
      var a = $(sel);
      a.classList.toggle('oculto', !wsp);
      if (wsp) a.href = 'https://wa.me/' + wsp + '?text=' + encodeURIComponent('Hola ' + emp.nombre + ', quería hacer una consulta.');
    });

    // Datos de contacto
    var items = [];
    if (emp.direccion) items.push('<li><b>Dirección</b><a href="' + esc($('#comoLlegar').href) + '" target="_blank" rel="noopener">' + esc(emp.direccion) + (emp.ciudad ? ', ' + esc(emp.ciudad) : '') + '</a></li>');
    if (emp.telefono) items.push('<li><b>Teléfono</b><a href="tel:' + esc(emp.telefono.replace(/[^\d+]/g, '')) + '">' + esc(emp.telefono) + '</a></li>');
    if (wsp) items.push('<li><b>WhatsApp</b><a href="https://wa.me/' + wsp + '" target="_blank" rel="noopener">+' + esc(wsp) + '</a></li>');
    if (emp.email) items.push('<li><b>Email</b><a href="mailto:' + esc(emp.email) + '">' + esc(emp.email) + '</a></li>');
    if (emp.instagram) {
      var ig = emp.instagram.replace(/^@/, '');
      items.push('<li><b>Instagram</b><a href="https://instagram.com/' + encodeURIComponent(ig) + '" target="_blank" rel="noopener">@' + esc(ig) + '</a></li>');
    }
    $('#datosContacto').innerHTML = items.join('');
  }

  function rubrosActuales() {
    // Rubros cargados en la empresa + los que usen los productos
    var lista = (S.datos.empresa.rubros || []).map(texto).filter(Boolean);
    S.datos.productos.forEach(function (p) {
      if (p.categoria && lista.indexOf(p.categoria) < 0) lista.push(p.categoria);
    });
    return lista;
  }

  function renderRubros() {
    var rubros = (S.datos.empresa.rubros || []).map(texto).filter(Boolean);
    $('#rubros').parentElement.classList.toggle('oculto', !rubros.length);
    $('#rubros').innerHTML = rubros.map(function (r) {
      return '<button type="button" class="rubro" data-accion="filtrarRubro" data-rubro="' + esc(r) + '">' +
        '<span class="rubro-icono">' + esc(r.charAt(0).toUpperCase()) + '</span>' + esc(r) + '</button>';
    }).join('');
  }

  function productosVisibles() {
    return S.datos.productos.filter(function (p) { return S.admin || p.visible !== false; });
  }

  function renderDestacados() {
    var lista = productosVisibles().filter(function (p) { return p.destacado; });
    $('#bloqueDestacados').classList.toggle('oculto', !lista.length);
    $('#destacados').innerHTML = lista.map(tarjeta).join('');
  }

  function renderCatalogo() {
    // Chips de filtro
    var rubros = ['Todos'].concat(rubrosActuales());
    if (rubros.indexOf(S.filtro) < 0) S.filtro = 'Todos';
    $('#chips').innerHTML = rubros.map(function (r) {
      return '<button type="button" class="chip' + (r === S.filtro ? ' activo' : '') + '" data-accion="filtrarChip" data-rubro="' + esc(r) + '">' + esc(r) + '</button>';
    }).join('');

    var q = S.busqueda.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    var lista = productosVisibles().filter(function (p) {
      if (S.filtro !== 'Todos' && p.categoria !== S.filtro) return false;
      if (!q) return true;
      var t = (p.nombre + ' ' + p.descripcion + ' ' + p.categoria).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
      return t.indexOf(q) >= 0;
    });

    var html;
    if (lista.length) {
      html = lista.map(tarjeta).join('');
    } else if (S.errorCarga && S.errorCarga !== 'noexiste' && !S.datos.productos.length) {
      html = '<div class="vacio">No pudimos cargar los productos en este momento. Probá de nuevo en un rato.</div>';
    } else if (!S.datos.productos.length) {
      html = '<div class="vacio">' + (S.admin ? 'Todavía no hay productos. Tocá "+ Producto" para cargar el primero.' : 'Muy pronto vas a ver nuestros productos acá.') + '</div>';
    } else {
      html = '<div class="vacio">No encontramos productos con esa búsqueda.</div>';
    }
    $('#catalogo').innerHTML = html;
  }

  var ICONO_HERRAMIENTA = '<svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z"/></svg>';

  function tarjeta(p) {
    var emp = S.datos.empresa;
    var foto = Imagenes.esFotoValida(p.foto)
      ? '<img src="' + esc(p.foto) + '" alt="' + esc(p.nombre) + '" loading="lazy">'
      : '<div class="foto-vacia">' + ICONO_HERRAMIENTA + esc(p.categoria || '') + '</div>';
    var precio = tienePrecio(p)
      ? '<span class="precio">' + esc(formatoPrecio(p.precio)) + '</span>'
      : '<span class="precio consultar">Consultar precio</span>';
    var wsp = soloDigitos(emp.whatsapp);
    var boton = wsp
      ? '<a class="btn btn-wsp btn-chico" target="_blank" rel="noopener" href="https://wa.me/' + wsp + '?text=' +
        encodeURIComponent('Hola ' + emp.nombre + ', quería consultar por: ' + p.nombre) + '">Consultar</a>'
      : '';

    var etiquetas = '';
    var admin = '';
    if (S.admin) {
      var marcas = [];
      if (p.visible === false) marcas.push('<span class="etiqueta">Oculto</span>');
      if (p.destacado) marcas.push('<span class="etiqueta">Destacado</span>');
      if (S.borrador && S.borrador.productos && S.borrador.productos[p.id]) marcas.push('<span class="etiqueta cambio">Sin subir</span>');
      etiquetas = marcas.length ? '<div class="etiquetas">' + marcas.join('') + '</div>' : '';
      admin = '<div class="producto-admin">' +
        '<button type="button" class="btn btn-borde btn-chico" data-accion="editarProducto" data-id="' + esc(p.id) + '">Editar</button>' +
        '<button type="button" class="btn btn-borde btn-chico" data-accion="eliminarProducto" data-id="' + esc(p.id) + '">Eliminar</button></div>';
    }

    return '<article class="producto' + (S.admin && p.visible === false ? ' apagado' : '') + '">' + etiquetas +
      '<div class="producto-foto">' + foto + '</div>' +
      '<div class="producto-cuerpo">' +
      (p.categoria ? '<span class="producto-cat">' + esc(p.categoria) + '</span>' : '') +
      '<span class="producto-nombre">' + esc(p.nombre) + '</span>' +
      (p.descripcion ? '<p class="producto-desc">' + esc(p.descripcion) + '</p>' : '') +
      '<div class="producto-pie">' + precio + boton + '</div></div>' + admin + '</article>';
  }

  /* =========================================================
     MODO EDICIÓN
     ========================================================= */
  function activarAdmin(si) {
    S.admin = !!si;
    S.estado = S.estado && S.estado.tipo === 'error' ? S.estado : null;
    renderTodo();
  }

  /* ---------- Producto ---------- */
  function abrirProducto(id) {
    var p = id ? S.datos.productos.find(function (x) { return x.id === id; }) : null;
    S.editandoId = p ? p.id : null;
    S.fotoEnEdicion = p && Imagenes.esFotoValida(p.foto) ? p.foto : '';
    $('#prodTitulo').textContent = p ? 'Editar producto' : 'Nuevo producto';

    var rubros = rubrosActuales();
    if (p && p.categoria && rubros.indexOf(p.categoria) < 0) rubros.push(p.categoria);
    $('#pCategoria').innerHTML = '<option value="">Sin rubro</option>' + rubros.map(function (r) {
      return '<option value="' + esc(r) + '">' + esc(r) + '</option>';
    }).join('');

    $('#pNombre').value = p ? p.nombre : '';
    $('#pCategoria').value = p ? (p.categoria || '') : (S.filtro !== 'Todos' ? S.filtro : '');
    $('#pPrecio').value = p && tienePrecio(p) ? p.precio : '';
    $('#pDescripcion').value = p ? (p.descripcion || '') : '';
    $('#pDestacado').checked = p ? !!p.destacado : false;
    $('#pVisible').checked = p ? p.visible !== false : true;
    $('#pFoto').value = '';
    $('#prodError').textContent = '';
    pintarFotoPrevia();
    $('#dlgProducto').showModal();
    $('#pNombre').focus();
  }

  function pintarFotoPrevia() {
    $('#pFotoPrevia').innerHTML = S.fotoEnEdicion ? '<img src="' + esc(S.fotoEnEdicion) + '" alt="">' : 'Sin foto';
    $('#pQuitarFoto').classList.toggle('oculto', !S.fotoEnEdicion);
  }

  function guardarProducto(ev) {
    ev.preventDefault();
    var nombre = texto($('#pNombre').value);
    var precioTxt = texto($('#pPrecio').value);
    var precio = precioTxt === '' ? null : Number(precioTxt);
    if (!nombre) { $('#prodError').textContent = 'Poné el nombre del producto.'; return; }
    if (precio !== null && (!isFinite(precio) || precio < 0)) { $('#prodError').textContent = 'El precio tiene que ser un número positivo, o dejalo vacío.'; return; }

    var producto = {
      id: S.editandoId || nuevoId(),
      nombre: nombre.slice(0, 80),
      categoria: texto($('#pCategoria').value),
      descripcion: texto($('#pDescripcion').value).slice(0, 300),
      precio: precio === null || precio === 0 ? null : Math.round(precio),
      foto: S.fotoEnEdicion || '',
      destacado: $('#pDestacado').checked,
      visible: $('#pVisible').checked
    };
    registrarCambio(function (b) { b.productos[producto.id] = producto; });
    $('#dlgProducto').close();
    toast('Guardado en este equipo. Tocá "Guardar (git)" para publicarlo.');
  }

  async function eliminarProducto(id) {
    var p = S.datos.productos.find(function (x) { return x.id === id; });
    if (!p) return;
    var ok = await preguntar({
      titulo: 'Eliminar producto',
      html: '<p>¿Eliminar <b>' + esc(p.nombre) + '</b>?</p><small>Si solo querés sacarlo un tiempo, mejor editalo y destildá "Visible".</small>',
      si: 'Eliminar'
    });
    if (!ok) return;
    var estaEnServidor = !!(S.servidor.datos && (S.servidor.datos.productos || []).some(function (x) { return x.id === id; }));
    registrarCambio(function (b) {
      if (estaEnServidor) b.productos[id] = null;   // marcar como eliminado
      else delete b.productos[id];                  // era nuevo: simplemente se descarta
    });
  }

  /* ---------- Empresa ---------- */
  function abrirEmpresa() {
    var e = S.datos.empresa;
    var f = $('#formEmpresa');
    ['nombre', 'eslogan', 'descripcion', 'direccion', 'ciudad', 'telefono', 'whatsapp', 'email', 'instagram', 'horarios'].forEach(function (k) {
      f.elements[k].value = e[k] || '';
    });
    f.elements.rubros.value = (e.rubros || []).join('\n');
    $('#empError').textContent = '';
    $('#dlgEmpresa').showModal();
  }

  function guardarEmpresa(ev) {
    ev.preventDefault();
    var f = ev.target;
    var nueva = {};
    ['nombre', 'eslogan', 'descripcion', 'direccion', 'ciudad', 'telefono', 'email', 'instagram', 'horarios'].forEach(function (k) {
      nueva[k] = texto(f.elements[k].value);
    });
    nueva.whatsapp = soloDigitos(f.elements.whatsapp.value);
    nueva.rubros = f.elements.rubros.value.split('\n').map(texto).filter(Boolean)
      .filter(function (r, i, arr) { return arr.indexOf(r) === i; });
    if (!nueva.nombre) { $('#empError').textContent = 'Poné el nombre de la empresa.'; return; }
    if (nueva.whatsapp && (nueva.whatsapp.length < 10 || nueva.whatsapp.length > 15)) {
      $('#empError').textContent = 'El WhatsApp parece incompleto. Ejemplo: 5492974123456.'; return;
    }
    registrarCambio(function (b) { b.empresa = nueva; });
    $('#dlgEmpresa').close();
    toast('Guardado en este equipo. Tocá "Guardar (git)" para publicarlo.');
  }

  /* ---------- Configuración y token ----------
     El panel se abre SOLO desde "Guardar (git)", cuando falta algún dato
     o cuando el commit falló por token o configuración. */
  function abrirConfig(motivo) {
    var f = $('#formConfig');
    f.elements.usuario.value = S.cfg.usuario;
    f.elements.repo.value = S.cfg.repo;
    f.elements.rama.value = S.cfg.rama;
    f.elements.ruta.value = S.cfg.ruta;
    f.elements.token.value = '';
    f.elements.token.placeholder = S.token ? 'Token cargado: ' + Almacen.tokenOculto(S.token) : 'Pegá tu token (empieza con github_pat_)';
    $('#cTokenAyuda').textContent = S.token
      ? 'Dejalo vacío para seguir usando el token actual, o pegá uno nuevo para reemplazarlo.'
      : 'Se guarda solo en este navegador. Nunca se sube a GitHub.';
    $('#cfgMotivo').textContent = motivo || '';
    $('#cfgError').textContent = '';
    $('#cfgOlvidar').classList.toggle('oculto', !S.token);
    $('#dlgConfig').showModal();
  }

  async function guardarConfig(ev) {
    ev.preventDefault();
    var f = ev.target;
    var nueva = {
      usuario: texto(f.elements.usuario.value),
      repo: texto(f.elements.repo.value),
      rama: texto(f.elements.rama.value) || 'data',
      ruta: texto(f.elements.ruta.value).replace(/^\/+/, '') || 'data/datos.json'
    };
    var token = texto(f.elements.token.value);
    if (!nueva.usuario || !nueva.repo) { $('#cfgError').textContent = 'Completá el usuario y el repositorio.'; return; }
    if (!token && !S.token) { $('#cfgError').textContent = 'Pegá tu token de GitHub para poder subir.'; return; }

    var cambioDestino = nueva.usuario !== S.cfg.usuario || nueva.repo !== S.cfg.repo || nueva.rama !== S.cfg.rama || nueva.ruta !== S.cfg.ruta;
    try {
      Almacen.guardarConfig(nueva);
      if (token) Almacen.guardarToken(token);
    } catch (e) {
      $('#cfgError').textContent = 'No se pudo guardar en este navegador (¿modo privado o sin espacio?).';
      return;
    }
    S.cfg = Almacen.leerConfig();
    S.token = Almacen.leerToken();
    $('#dlgConfig').close();
    S.estado = null;

    // Si cambió el destino, hay que leer el archivo de ahí para tener su sha.
    if (cambioDestino) {
      var ok = await cargarDelServidor();
      recalcular();
      renderTodo();
      if (!ok) return;
    }
    guardarGit();
  }

  async function olvidarToken() {
    var ok = await preguntar({
      titulo: 'Olvidar token',
      html: '<p>Se borra el token de este navegador. Tus cambios sin subir <b>no se borran</b>.</p>',
      si: 'Olvidar token'
    });
    if (!ok) return;
    Almacen.olvidarToken();
    S.token = '';
    S.estado = null;
    if ($('#dlgConfig').open) $('#dlgConfig').close();
    renderBarra();
    toast('Token borrado de este equipo.');
  }

  async function descartarCambios() {
    var ok = await preguntar({
      titulo: 'Descartar cambios',
      html: '<p>Se borran todos los cambios que todavía no subiste y vuelve a mostrarse lo que está en GitHub.</p>',
      si: 'Descartar'
    });
    if (!ok) return;
    S.borrador = null;
    S.estado = null;
    Almacen.borrarBorrador();
    recalcular();
    renderTodo();
    toast('Cambios descartados.');
  }

  /* =========================================================
     EVENTOS
     ========================================================= */
  var ACCIONES = {
    guardarGit: function () { guardarGit(); },
    recargar: function () { recargarServidor(); },
    editarEmpresa: abrirEmpresa,
    nuevoProducto: function () { abrirProducto(null); },
    editarProducto: function (b) { abrirProducto(b.dataset.id); },
    eliminarProducto: function (b) { eliminarProducto(b.dataset.id); },
    olvidarToken: function () { olvidarToken(); },
    descartar: function () { descartarCambios(); },
    salirAdmin: function () {
      history.replaceState(null, '', location.pathname + location.search);
      activarAdmin(false);
    },
    filtrarChip: function (b) { S.filtro = b.dataset.rubro; renderCatalogo(); },
    filtrarRubro: function (b) {
      S.filtro = b.dataset.rubro;
      renderCatalogo();
      $('#productos').scrollIntoView({ behavior: 'smooth' });
    },
    desplazar: function (b) {
      var c = $('#destacados');
      c.scrollBy({ left: Number(b.dataset.dir) * c.clientWidth * 0.8, behavior: 'smooth' });
    }
  };

  function conectarEventos() {
    document.addEventListener('click', function (ev) {
      var ir = ev.target.closest('[data-ir]');
      if (ir) {
        var destino = document.getElementById(ir.dataset.ir);
        if (destino) destino.scrollIntoView({ behavior: 'smooth' });
        return;
      }
      var b = ev.target.closest('[data-accion]');
      if (b && ACCIONES[b.dataset.accion]) { ev.preventDefault(); ACCIONES[b.dataset.accion](b); return; }
      var cerrar = ev.target.closest('[data-cerrar]');
      if (cerrar) cerrar.closest('dialog').close();
    });

    $('#buscador').addEventListener('input', function (ev) { S.busqueda = ev.target.value.trim(); renderCatalogo(); });
    $('#formProducto').addEventListener('submit', guardarProducto);
    $('#formEmpresa').addEventListener('submit', guardarEmpresa);
    $('#formConfig').addEventListener('submit', guardarConfig);
    $('#cfgOlvidar').addEventListener('click', function () { olvidarToken(); });

    $('#pFoto').addEventListener('change', async function (ev) {
      var archivo = ev.target.files && ev.target.files[0];
      if (!archivo) return;
      $('#prodError').textContent = '';
      try {
        S.fotoEnEdicion = await Imagenes.achicar(archivo);
        pintarFotoPrevia();
      } catch (e) {
        $('#prodError').textContent = e.message;
      }
    });
    $('#pQuitarFoto').addEventListener('click', function () { S.fotoEnEdicion = ''; $('#pFoto').value = ''; pintarFotoPrevia(); });

    // Entrar al modo edición con #admin en la URL (link "Administrar" del pie)
    window.addEventListener('hashchange', function () {
      if (location.hash === '#admin') activarAdmin(true);
    });

    // Avisar al cerrar la pestaña si hay cambios sin subir
    window.addEventListener('beforeunload', function (ev) {
      if (S.borrador) { ev.preventDefault(); ev.returnValue = ''; }
    });

    window.addEventListener('resize', function () {
      if (S.admin) document.documentElement.style.setProperty('--alto-barra', $('#barraAdmin').offsetHeight + 'px');
    });
  }

  /* =========================================================
     INICIO
     ========================================================= */
  async function iniciar() {
    conectarEventos();
    S.admin = location.hash === '#admin';
    recalcular();
    renderTodo();

    await cargarDelServidor();

    // ¿Quedó un borrador de otra vez? → hay cambios sin subir: preguntar.
    var b = Almacen.leerBorrador();
    if (b) {
      recalcular();
      renderTodo();
      var cuando = b.modificado ? new Date(b.modificado) : null;
      var recuperar = await preguntar({
        titulo: 'Hay cambios sin subir',
        html: '<p>En este equipo quedaron cambios que todavía no se subieron a GitHub' +
          (cuando && !isNaN(cuando) ? ' (último cambio: ' + esc(cuando.toLocaleString('es-AR')) + ')' : '') + '.</p>' +
          '<p>¿Los recuperás o los descartás?</p>',
        si: 'Recuperar',
        no: 'Descartar'
      });
      if (recuperar) {
        S.borrador = { creado: b.creado, modificado: b.modificado, empresa: b.empresa || null, productos: b.productos || {} };
        S.admin = true;
        toast('Cambios recuperados. Tocá "Guardar (git)" para subirlos.');
      } else {
        Almacen.borrarBorrador();
      }
    }

    recalcular();
    renderTodo();
  }

  document.addEventListener('DOMContentLoaded', iniciar);
})();
