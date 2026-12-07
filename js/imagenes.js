/* =========================================================
   imagenes.js
   Achica una foto elegida por la persona y la convierte en texto
   ("data URL" JPEG) para guardarla DENTRO del JSON.
   Así las fotos viajan en el mismo commit que el resto de los datos
   y no hace falta ningún otro commit.
   Tamaño final aproximado: 30 a 70 KB por foto.
   ========================================================= */
var Imagenes = (function () {
  'use strict';

  var LADO_MAXIMO = 640;   // píxeles del lado más largo
  var CALIDAD = 0.72;      // calidad JPEG (0 a 1)

  function achicar(archivo) {
    return new Promise(function (resolve, reject) {
      if (!archivo || !/^image\//.test(archivo.type)) {
        reject(new Error('El archivo elegido no es una imagen.'));
        return;
      }
      var url = URL.createObjectURL(archivo);
      var img = new Image();
      img.onload = function () {
        var escala = Math.min(1, LADO_MAXIMO / Math.max(img.width, img.height));
        var ancho = Math.round(img.width * escala);
        var alto = Math.round(img.height * escala);
        var lienzo = document.createElement('canvas');
        lienzo.width = ancho;
        lienzo.height = alto;
        var ctx = lienzo.getContext('2d');
        ctx.fillStyle = '#ffffff';            // fondo blanco para PNG con transparencia
        ctx.fillRect(0, 0, ancho, alto);
        ctx.drawImage(img, 0, 0, ancho, alto);
        URL.revokeObjectURL(url);
        resolve(lienzo.toDataURL('image/jpeg', CALIDAD));
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('No se pudo leer la imagen. Probá con una foto JPG o PNG.'));
      };
      img.src = url;
    });
  }

  // Solo aceptamos fotos generadas así (evita meter HTML o links raros).
  function esFotoValida(v) {
    return typeof v === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(v);
  }

  return { achicar: achicar, esFotoValida: esFotoValida };
})();
