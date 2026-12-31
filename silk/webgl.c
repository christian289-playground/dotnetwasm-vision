#include <emscripten/html5_webgl.h>

int webgl_open(const char *selector) {
  EmscriptenWebGLContextAttributes options;
  emscripten_webgl_init_context_attributes(&options);
  options.majorVersion = 2;
  options.antialias = 1;
  options.powerPreference = EM_WEBGL_POWER_PREFERENCE_HIGH_PERFORMANCE;
  EMSCRIPTEN_WEBGL_CONTEXT_HANDLE context = emscripten_webgl_create_context(selector, &options);
  if (context > 0) emscripten_webgl_make_context_current(context);
  return (int)context;
}

void *webgl_proc(const char *name) { return emscripten_webgl_get_proc_address(name); }
