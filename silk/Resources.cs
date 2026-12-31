using System.Runtime.InteropServices;
using System.Runtime.InteropServices.JavaScript;
using System.Text;
using Silk.NET.OpenGLES;

internal readonly record struct Slot(int Name, int Location, GLEnum Type, int Size, int Unit);

internal sealed class Shader
{
    public uint Handle;
    public int Id, Frame = -1, Material = -1;
    public Slot[] Slots = [];
    public int[] ByName = [];
    public (int Name, uint Location)[] Attributes = [];
    public int ModelView = -1, Model = -1, Normal = -1, Receive = -1, Center = -1, Clipping = -1, Projection = -1;
}

internal readonly record struct Attribute(int Name, int Buffer, int Size, GLEnum Type, bool Normalized, int Stride, int Offset, int Divisor);

internal sealed class Geometry
{
    public int Index;
    public GLEnum IndexType;
    public Attribute[] Attributes = [];
    public readonly Dictionary<int, uint> Arrays = [];
}

/// <summary>GPU objects, addressed by the ids that silk/bridge.js assigns.</summary>
public static unsafe partial class Renderer
{
    private const int MaxUnits = 16;

    [DllImport("webgl")] private static extern int webgl_open(byte* selector);
    [DllImport("webgl")] private static extern nint webgl_proc(byte* name);

    private static GL gl = null!;
    private static byte* scratch;
    private static int capacity;
    private static float maxAnisotropy;
    private static int[] reliefs = [];
    private static uint blank2D, blank3D, blankCube;
    private static readonly Dictionary<string, int> names = [];
    private static readonly Dictionary<int, Shader> shaders = [];
    private static readonly Dictionary<int, uint> buffers = [];
    private static readonly Dictionary<int, Geometry> geometries = [];
    private static readonly Dictionary<int, uint> textures = [];

    /// <summary>Uniforms that C# fills in for every program. Materials supply the others.</summary>
    private static readonly HashSet<string> shared =
    [
        "projectionMatrix", "viewMatrix", "cameraPosition", "isOrthographic", "toneMappingExposure", "fogColor", "fogNear", "fogFar", "fogDensity",
        "ambientLightColor", "directionalShadowMap", "directionalShadowMatrix", "spotShadowMap", "spotLightMatrix", "transmissionSamplerMap", "transmissionSamplerSize"
    ];

    public static void Main() => GC.KeepAlive(Signatures.All);

    [JSExport]
    internal static string Open(string selector)
    {
        int context;
        fixed (byte* text = Encoding.UTF8.GetBytes(selector + '\0')) context = webgl_open(text);
        if (context <= 0) throw new InvalidOperationException("WebGL 2 컨텍스트를 만들지 못했습니다.");
        gl = GL.GetApi(static name =>
        {
            fixed (byte* text = Encoding.UTF8.GetBytes(name + '\0')) return webgl_proc(text);
        });
        gl.GetFloat((GLEnum)0x84FF, out maxAnisotropy);
        reliefs = [Name("normalScale"), Name("bumpScale"), Name("clearcoatNormalScale")];
        int white = -1;
        blank2D = gl.GenTexture();
        gl.BindTexture(GLEnum.Texture2D, blank2D);
        gl.TexImage2D(GLEnum.Texture2D, 0, (int)GLEnum.Rgba8, 1, 1, 0, GLEnum.Rgba, GLEnum.UnsignedByte, &white);
        blank3D = gl.GenTexture();
        gl.BindTexture(GLEnum.Texture3D, blank3D);
        gl.TexImage3D(GLEnum.Texture3D, 0, (int)GLEnum.Rgba8, 1, 1, 1, 0, GLEnum.Rgba, GLEnum.UnsignedByte, &white);
        blankCube = gl.GenTexture();
        gl.BindTexture(GLEnum.TextureCubeMap, blankCube);
        for (int face = 0; face < 6; face++)
            gl.TexImage2D(GLEnum.TextureCubeMapPositiveX + face, 0, (int)GLEnum.Rgba8, 1, 1, 0, GLEnum.Rgba, GLEnum.UnsignedByte, &white);
        return $"Silk.NET {typeof(GL).Assembly.GetName().Version?.ToString(3)}";
    }

    /// <summary>Shared transfer buffer. Its address stays valid until a larger one is requested.</summary>
    [JSExport]
    internal static int Reserve(int bytes)
    {
        if (bytes > capacity)
        {
            NativeMemory.Free(scratch);
            capacity = Math.Max(bytes, capacity * 2);
            scratch = (byte*)NativeMemory.Alloc((nuint)capacity);
        }
        return (int)scratch;
    }

    [JSExport]
    internal static int Name(string name)
    {
        if (!names.TryGetValue(name, out int id)) names[name] = id = names.Count;
        return id;
    }

    /// <summary>Links a program and returns the uniforms its material has to supply.</summary>
    [JSExport]
    internal static string[] Program(int id, string vertex, string fragment)
    {
        Shader shader = shaders[id] = Link(id, vertex, fragment);
        var known = names.ToDictionary(pair => pair.Value, pair => pair.Key);
        return [.. shader.Slots.Select(slot => known[slot.Name]).Where(name => !shared.Contains(name) && !name.Contains('['))];
    }

    private static Shader Link(int id, string vertex, string fragment)
    {
        static uint Compile(GLEnum type, string source)
        {
            uint handle = gl.CreateShader(type);
            gl.ShaderSource(handle, source);
            gl.CompileShader(handle);
            gl.GetShader(handle, GLEnum.CompileStatus, out int compiled);
            return compiled != 0 ? handle : throw new InvalidOperationException("셰이더 컴파일 실패: " + gl.GetShaderInfoLog(handle));
        }
        uint program = gl.CreateProgram(), vs = Compile(GLEnum.VertexShader, vertex), fs = Compile(GLEnum.FragmentShader, fragment);
        gl.AttachShader(program, vs);
        gl.AttachShader(program, fs);
        gl.BindAttribLocation(program, 0, "position");
        gl.LinkProgram(program);
        gl.GetProgram(program, GLEnum.LinkStatus, out int linked);
        if (linked == 0) throw new InvalidOperationException("셰이더 연결 실패: " + gl.GetProgramInfoLog(program));
        gl.DeleteShader(vs);
        gl.DeleteShader(fs);

        var shader = new Shader { Handle = program, Id = id };
        gl.UseProgram(program);
        active = null;
        gl.GetProgram(program, GLEnum.ActiveUniforms, out int count);
        var slots = new List<Slot>(count);
        byte* text = stackalloc byte[256];
        int* units = stackalloc int[MaxUnits];
        int unit = 0;
        for (uint i = 0; i < count; i++)
        {
            uint length; int size; GLEnum type;
            gl.GetActiveUniform(program, i, 256, &length, &size, &type, text);
            string name = Marshal.PtrToStringUTF8((nint)text, (int)length);
            int location = gl.GetUniformLocation(program, name);
            if (name.EndsWith("[0]")) name = name[..^3];
            switch (name)
            {
                case "modelViewMatrix": shader.ModelView = location; continue;
                case "modelMatrix": shader.Model = location; continue;
                case "normalMatrix": shader.Normal = location; continue;
                case "receiveShadow": shader.Receive = location; continue;
                case "center": shader.Center = location; continue;
                case "clippingPlanes": shader.Clipping = location; continue;
                case "shadowProjection": shader.Projection = location; continue;
            }
            int first = -1;
            if (type is GLEnum.Sampler2D or GLEnum.Sampler3D or GLEnum.SamplerCube or GLEnum.Sampler2DShadow)
            {
                // Samplers of different kinds may never share a unit, even while unused.
                if (unit + size > MaxUnits) throw new NotSupportedException($"텍스처가 {MaxUnits}장을 넘는 재질은 지원하지 않습니다.");
                first = unit;
                for (int k = 0; k < size; k++) units[k] = unit++;
                gl.Uniform1(location, (uint)size, units);
            }
            slots.Add(new Slot(Name(name), location, type, size, first));
        }
        shader.Slots = [.. slots];
        shader.ByName = new int[names.Count];
        Array.Fill(shader.ByName, -1);
        for (int i = 0; i < slots.Count; i++) shader.ByName[slots[i].Name] = i;

        gl.GetProgram(program, GLEnum.ActiveAttributes, out count);
        var attributes = new List<(int, uint)>(count);
        for (uint i = 0; i < count; i++)
        {
            uint length; int size; GLEnum type;
            gl.GetActiveAttrib(program, i, 256, &length, &size, &type, text);
            string name = Marshal.PtrToStringUTF8((nint)text, (int)length);
            int location = gl.GetAttribLocation(program, name);
            if (location >= 0) attributes.Add((Name(name), (uint)location)); // gl_VertexID has none
        }
        shader.Attributes = [.. attributes];
        return shader;
    }

    [JSExport]
    internal static void Buffer(int id, bool index, int bytes, bool dynamic)
    {
        if (!buffers.TryGetValue(id, out uint handle)) buffers[id] = handle = gl.GenBuffer();
        gl.BindVertexArray(0);
        GLEnum target = index ? GLEnum.ElementArrayBuffer : GLEnum.ArrayBuffer;
        gl.BindBuffer(target, handle);
        gl.BufferData(target, (nuint)bytes, scratch, dynamic ? GLEnum.DynamicDraw : GLEnum.StaticDraw);
    }

    /// <summary>Scratch: index buffer, index type, then eight integers per attribute.</summary>
    [JSExport]
    internal static void Shape(int id, int attributes)
    {
        DeleteShape(id);
        int* v = (int*)scratch;
        var shape = new Geometry { Index = v[0], IndexType = (GLEnum)v[1], Attributes = new Attribute[attributes] };
        v += 2;
        for (int i = 0; i < attributes; i++, v += 8)
            shape.Attributes[i] = new Attribute(v[0], v[1], v[2], (GLEnum)v[3], v[4] != 0, v[5], v[6], v[7]);
        geometries[id] = shape;
    }

    /// <summary>
    /// Scratch: fourteen integers, then tightly packed texels. A cube map stores six faces per mip level,
    /// and its "depth" counts those levels.
    /// </summary>
    [JSExport]
    internal static void Texture(int id)
    {
        int* v = (int*)scratch;
        GLEnum target = v[0] switch { 1 => GLEnum.Texture3D, 2 => GLEnum.TextureCubeMap, _ => GLEnum.Texture2D };
        int storage = v[1], width = v[4], height = v[5], depth = v[6];
        GLEnum format = (GLEnum)v[2], type = (GLEnum)v[3];
        byte* texels = (byte*)(v + 14);
        if (!textures.TryGetValue(id, out uint handle)) textures[id] = handle = gl.GenTexture();
        gl.ActiveTexture(GLEnum.Texture0);
        gl.BindTexture(target, handle);
        gl.PixelStore(GLEnum.UnpackAlignment, 1);
        if (target == GLEnum.Texture3D) gl.TexImage3D(target, 0, storage, (uint)width, (uint)height, (uint)depth, 0, format, type, texels);
        else if (target == GLEnum.Texture2D) gl.TexImage2D(target, 0, storage, (uint)width, (uint)height, 0, format, type, texels);
        else
        {
            for (int level = 0; level < depth; level++)
            for (int face = 0; face < 6; face++)
            {
                int side = width >> level;
                gl.TexImage2D(GLEnum.TextureCubeMapPositiveX + face, level, storage, (uint)side, (uint)side, 0, format, type, texels);
                texels += side * side * 4 * sizeof(float);
            }
            gl.TexParameter(target, GLEnum.TextureMaxLevel, depth - 1);
        }
        gl.TexParameter(target, GLEnum.TextureMagFilter, v[7]);
        gl.TexParameter(target, GLEnum.TextureMinFilter, v[8]);
        gl.TexParameter(target, GLEnum.TextureWrapS, v[9]);
        gl.TexParameter(target, GLEnum.TextureWrapT, v[10]);
        gl.TexParameter(target, GLEnum.TextureWrapR, v[11]);
        if (v[12] > 1 && maxAnisotropy > 1) gl.TexParameter(target, (GLEnum)0x84FE, Math.Min(v[12], maxAnisotropy));
        if (v[13] != 0) gl.GenerateMipmap(target);
    }

    [JSExport]
    internal static void DeleteBuffer(int id)
    {
        if (buffers.Remove(id, out uint handle)) gl.DeleteBuffer(handle);
    }

    [JSExport]
    internal static void DeleteShape(int id)
    {
        if (!geometries.Remove(id, out var shape)) return;
        foreach (uint array in shape.Arrays.Values) gl.DeleteVertexArray(array);
    }

    [JSExport]
    internal static void DeleteTexture(int id)
    {
        if (textures.Remove(id, out uint handle)) gl.DeleteTexture(handle);
    }

    private static void Bind(Shader shader, Geometry shape)
    {
        if (shape.Arrays.TryGetValue(shader.Id, out uint array))
        {
            gl.BindVertexArray(array);
            return;
        }
        shape.Arrays[shader.Id] = array = gl.GenVertexArray();
        gl.BindVertexArray(array);
        foreach (var (name, location) in shader.Attributes)
        {
            int found = Array.FindIndex(shape.Attributes, a => a.Name == name);
            if (found < 0) continue;
            var a = shape.Attributes[found];
            gl.BindBuffer(GLEnum.ArrayBuffer, buffers[a.Buffer]);
            // A matrix attribute occupies one location per column.
            int columns = a.Size == 16 ? 4 : 1, size = a.Size == 16 ? 4 : a.Size;
            for (uint c = 0; c < columns; c++)
            {
                gl.EnableVertexAttribArray(location + c);
                gl.VertexAttribPointer(location + c, size, a.Type, a.Normalized, (uint)a.Stride, (void*)(a.Offset + c * 16));
                if (a.Divisor > 0) gl.VertexAttribDivisor(location + c, (uint)a.Divisor);
            }
        }
        if (shape.Index >= 0) gl.BindBuffer(GLEnum.ElementArrayBuffer, buffers[shape.Index]);
    }
}
