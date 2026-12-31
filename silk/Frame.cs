using System.Numerics;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.JavaScript;
using Silk.NET.OpenGLES;

// silk/bridge.js writes these records. Doubles sit on even word offsets.
[StructLayout(LayoutKind.Sequential)]
internal struct View
{
    public Matrix Camera, Projection;
    public Vector3 Eye; public int Orthographic;
    public Vector4 Clear, Backdrop;
    public Vector3 Fog; public float FogNear;
    public Vector3 FogLinear; public float FogFar;
    public float FogDensity, Exposure;
    public int Width, Height, Target, Samples, Items, Lights, Materials, Shadows;
}

[StructLayout(LayoutKind.Sequential)]
internal struct Item
{
    public Matrix World;
    public Point3 Middle; public double Radius;
    public Vector2 Center;
    public int Shape, Material, Flags, Group, Order, Id, Mode, Start, Count, Instances;
}

[StructLayout(LayoutKind.Sequential)]
internal unsafe struct Light
{
    public int Id, Kind, Casts, Padding;
    public Vector3 Color, Ground;
    public float Distance, Decay, Cone, Penumbra;
    public float Intensity, Bias, NormalBias, Radius, Width, Height;
    public Point3 Position, Target;
    public Matrix View, Projection;
    public fixed float Shadow[16];
}

[StructLayout(LayoutKind.Sequential)]
internal struct Material
{
    public int Id, Shader, BackShader, BehindShader, Transmissive, Transparent, Side, ShadowSide;
    public int Blend, Equation, EquationAlpha, Source, Destination, SourceAlpha, DestinationAlpha;
    public int DepthTest, DepthWrite, DepthFunction, ColorWrite, Offset;
    public float OffsetFactor, OffsetUnits;
    public int Coverage, Planes, Intersection, ClipShadows, Cutout, Uniforms;
}

internal sealed class ShadowMap
{
    public uint Texture, Buffer;
    public int Width, Height;
}

internal sealed class Target
{
    public int Width, Height, Samples;
    public uint Texture, Buffer, Output, Color, Depth;
}

/// <summary>Draws one frame: shadow maps, the backdrop of see-through surfaces, then the scene itself.</summary>
public static unsafe partial class Renderer
{
    private const int Culled = 1, Casts = 2, Receives = 4, Instanced = 8;
    private const int Directional = 0, Spot = 1, Point = 2, Hemisphere = 3, Ambient = 4;
    private const int Front = 0, Back = 1, Double = 2;

    private static readonly List<float[]?> values = [];
    private static readonly List<uint[]?> samplers = [];
    private static readonly Dictionary<(string, int, string), int> fields = [];
    private static readonly Dictionary<int, ShadowMap> shadowMaps = [];
    private static readonly Dictionary<int, Target> targets = [];
    private static readonly Dictionary<int, Shader> depthShaders = [];
    private static readonly List<(int Item, double Depth)> opaque = [], transmissive = [], transparent = [];
    private static readonly uint[] bound = new uint[MaxUnits];
    private static readonly (Point3 Normal, double Constant)[] frustum = new (Point3, double)[6];
    private static int frame, calls, triangles;
    private static (int Material, int Side, bool Mirrored) state;
    private static Shader? active;
    private static View* view;
    private static Item* items;
    private static int* materialOffsets;
    private static byte* materialData;

    [JSExport]
    internal static void Render()
    {
        frame++;
        calls = triangles = 0;
        active = null;
        Array.Clear(bound);
        view = (View*)scratch;
        items = (Item*)(view + 1);
        var lights = (Light*)(items + view->Items);
        materialOffsets = (int*)(lights + view->Lights);
        materialData = (byte*)(materialOffsets + view->Materials + view->Materials % 2);
        ref Matrix camera = ref view->Camera;

        PrepareLights(lights, view->Lights);
        Set("projectionMatrix", view->Projection);
        Set("viewMatrix", camera);
        Set("cameraPosition", view->Eye);
        Set("isOrthographic", view->Orthographic);
        Set("toneMappingExposure", view->Exposure);
        Set("fogColor", view->Fog);
        Set("fogNear", view->FogNear);
        Set("fogFar", view->FogFar);
        Set("fogDensity", view->FogDensity);

        Matrix screen = view->Projection * camera;
        SetFrustum(screen);
        opaque.Clear();
        transmissive.Clear();
        transparent.Clear();
        for (int i = 0; i < view->Items; i++)
        {
            ref Item item = ref items[i];
            if ((item.Flags & Culled) != 0 && !Visible(item)) continue;
            double depth = screen.Point(item.World.Point(item.Middle)).Z;
            Material* material = MaterialOf(item);
            (material->Transmissive != 0 ? transmissive : material->Transparent != 0 ? transparent : opaque).Add((i, depth));
        }
        opaque.Sort(static (a, b) => Compare(a, b, false));
        transmissive.Sort(static (a, b) => Compare(a, b, true));
        transparent.Sort(static (a, b) => Compare(a, b, true));

        if (transmissive.Count > 0) DrawBehind(camera);
        Target? target = view->Target == 0 ? null : TargetOf(view->Target, (GLEnum)view->Target, view->Samples);
        Begin(target?.Buffer ?? 0, view->Clear);
        foreach (var (item, _) in opaque) Draw(items[item], camera);
        foreach (var (item, _) in transmissive) Draw(items[item], camera);
        foreach (var (item, _) in transparent) Draw(items[item], camera);
        if (target is { Samples: > 0 }) Resolve(target);
        gl.BindVertexArray(0);
    }

    /// <summary>Work done in the last frame, shadow passes included, as Three.js counts it.</summary>
    [JSExport] internal static int Calls() => calls;
    [JSExport] internal static int Triangles() => triangles;

    /// <summary>Copies the last offscreen frame to the transfer buffer and returns its address.</summary>
    [JSExport]
    internal static int Read(int type, int bytes)
    {
        Target target = targets[type];
        int address = Reserve(bytes);
        gl.BindFramebuffer(GLEnum.Framebuffer, target.Output);
        gl.ReadPixels(0, 0, (uint)target.Width, (uint)target.Height, GLEnum.Rgba, (GLEnum)type, scratch);
        gl.BindFramebuffer(GLEnum.Framebuffer, 0);
        return address;
    }

    private static Material* MaterialOf(in Item item) => (Material*)(materialData + materialOffsets[item.Material]);

    private static int Compare((int Item, double Depth) x, (int Item, double Depth) y, bool farFirst)
    {
        ref Item a = ref items[x.Item], b = ref items[y.Item];
        int order = a.Group.CompareTo(b.Group);
        if (order == 0) order = a.Order.CompareTo(b.Order);
        if (order == 0 && !farFirst) order = MaterialOf(a)->Id.CompareTo(MaterialOf(b)->Id);
        if (order == 0) order = farFirst ? y.Depth.CompareTo(x.Depth) : x.Depth.CompareTo(y.Depth);
        if (order == 0) order = a.Id.CompareTo(b.Id);
        return order != 0 ? order : x.Item.CompareTo(y.Item);
    }

    // ── Uniform values shared by every program in a frame ────────────────────

    private static void Set(int name, float* data, int count, int offset = 0, int total = 0)
    {
        while (values.Count <= name) values.Add(null);
        total = Math.Max(total, offset + count);
        float[]? target = values[name];
        if (target is null || target.Length < total) values[name] = target = new float[total];
        new ReadOnlySpan<float>(data, count).CopyTo(target.AsSpan(offset));
    }

    private static void Set(string name, float* data, int count, int offset = 0, int total = 0) => Set(Name(name), data, count, offset, total);
    private static void Set(string name, in Matrix value)
    {
        float* numbers = stackalloc float[16];
        value.CopyTo(numbers);
        Set(name, numbers, 16);
    }

    private static void Set(string name, float value) => Set(name, &value, 1);
    private static void Set(string name, Vector3 value) => Set(name, (float*)&value, 3);
    private static void Set(string array, int index, string field, float value) => Set(Field(array, index, field), &value, 1);
    private static void Set(string array, int index, string field, Vector3 value) => Set(Field(array, index, field), (float*)&value, 3);

    private static int Field(string array, int index, string field)
    {
        if (!fields.TryGetValue((array, index, field), out int id)) fields[(array, index, field)] = id = Name($"{array}[{index}].{field}");
        return id;
    }

    private static void SetSampler(string name, int index, int total, uint texture)
    {
        int id = Name(name);
        while (samplers.Count <= id) samplers.Add(null);
        if (samplers[id] is not { } maps || maps.Length != total) samplers[id] = maps = new uint[total];
        maps[index] = texture;
    }

    private static void Upload(in Slot slot, float* data, int floats)
    {
        int width = slot.Type switch
        {
            GLEnum.FloatVec2 => 2, GLEnum.FloatVec3 => 3, GLEnum.FloatVec4 => 4, GLEnum.FloatMat3 => 9, GLEnum.FloatMat4 => 16, _ => 1
        };
        uint count = (uint)Math.Min(slot.Size, floats / width);
        if (count == 0) return;
        switch (slot.Type)
        {
            case GLEnum.Float: gl.Uniform1(slot.Location, count, data); break;
            case GLEnum.FloatVec2: gl.Uniform2(slot.Location, count, data); break;
            case GLEnum.FloatVec3: gl.Uniform3(slot.Location, count, data); break;
            case GLEnum.FloatVec4: gl.Uniform4(slot.Location, count, data); break;
            case GLEnum.FloatMat3: gl.UniformMatrix3(slot.Location, count, false, data); break;
            case GLEnum.FloatMat4: gl.UniformMatrix4(slot.Location, count, false, data); break;
            case GLEnum.Int or GLEnum.Bool: gl.Uniform1(slot.Location, (int)*data); break;
            default: throw new NotSupportedException($"지원하지 않는 유니폼 형식 {slot.Type}");
        }
    }

    private static void BindTexture(int unit, GLEnum target, uint texture)
    {
        if (bound[unit] == texture) return;
        bound[unit] = texture;
        gl.ActiveTexture((GLEnum)((int)GLEnum.Texture0 + unit));
        gl.BindTexture(target, texture);
    }

    /// <summary>Binds a texture to change it, whatever the cache above believes.</summary>
    private static void Edit(uint texture)
    {
        bound[0] = texture;
        gl.ActiveTexture(GLEnum.Texture0);
        gl.BindTexture(GLEnum.Texture2D, texture);
    }

    private static void Use(Shader shader)
    {
        if (active != shader)
        {
            active = shader;
            gl.UseProgram(shader.Handle);
            // Texture units belong to the context, so another program may have changed them.
            shader.Material = -1;
            foreach (ref readonly Slot slot in shader.Slots.AsSpan())
            {
                if (slot.Unit < 0 || slot.Name >= samplers.Count || samplers[slot.Name] is not { } maps) continue;
                for (int i = 0; i < slot.Size && i < maps.Length; i++) BindTexture(slot.Unit + i, GLEnum.Texture2D, maps[i]);
            }
        }
        if (shader.Frame == frame) return;
        shader.Frame = frame;
        foreach (ref readonly Slot slot in shader.Slots.AsSpan())
            if (slot.Unit < 0 && slot.Name < values.Count && values[slot.Name] is { } data)
                fixed (float* first = data) Upload(slot, first, data.Length);
    }

    /// <param name="turned">Draws the back of a double-sided material, whose bumps and normal maps point the other way.</param>
    private static void Apply(Shader shader, int index, Material* material, in Matrix camera, bool turned = false)
    {
        if (shader.Material == index) return;
        shader.Material = index;
        double* clip = (double*)(material + 1);
        if (shader.Clipping >= 0 && material->Planes > 0) Clip(shader, clip, material->Planes, camera);
        int* stream = (int*)(clip + material->Planes * 4);
        for (int i = 0; i < material->Uniforms; i++)
        {
            // Name, number of floats, floats. A negative length marks a texture id.
            int name = stream[0], count = stream[1], found = name < shader.ByName.Length ? shader.ByName[name] : -1;
            stream += 2;
            if (found >= 0)
            {
                ref readonly Slot slot = ref shader.Slots[found];
                if (count >= 0)
                {
                    var numbers = (float*)stream;
                    Vector2 opposite;
                    if (turned && reliefs.Contains(name))
                    {
                        opposite = -*(Vector2*)numbers;
                        numbers = (float*)&opposite;
                    }
                    Upload(slot, numbers, count);
                }
                else if (slot.Unit >= 0)
                {
                    var (target, blank) = slot.Type switch
                    {
                        GLEnum.Sampler3D => (GLEnum.Texture3D, blank3D),
                        GLEnum.SamplerCube => (GLEnum.TextureCubeMap, blankCube),
                        _ => (GLEnum.Texture2D, blank2D)
                    };
                    BindTexture(slot.Unit, target, textures.GetValueOrDefault(*stream, blank));
                }
            }
            stream += Math.Abs(count);
        }
    }

    /// <summary>World planes become view-space planes. Views are rigid, so the normal only rotates.</summary>
    private static void Clip(Shader shader, double* source, int count, in Matrix camera)
    {
        const int limit = 16;
        count = Math.Min(count, limit);
        Vector4* planes = stackalloc Vector4[limit];
        for (int i = 0; i < count; i++, source += 4)
        {
            var world = new Point3(source[0], source[1], source[2]);
            Point3 normal = camera.Direction(world);
            planes[i] = new Vector4(normal, (float)-camera.Point(world * -source[3]).Dot(normal));
        }
        gl.Uniform4(shader.Clipping, (uint)count, (float*)planes);
    }

    // ── Drawing ──────────────────────────────────────────────────────────────

    private static void Begin(uint buffer, Vector4 color)
    {
        state = (-1, 0, false);
        gl.BindFramebuffer(GLEnum.Framebuffer, buffer);
        gl.Viewport(0, 0, (uint)view->Width, (uint)view->Height);
        gl.ColorMask(true, true, true, true);
        gl.DepthMask(true);
        gl.ClearColor(color.X, color.Y, color.Z, color.W);
        gl.Clear((uint)(GLEnum.ColorBufferBit | GLEnum.DepthBufferBit));
    }

    /// <summary>
    /// See-through materials bend the picture behind them. That picture holds the opaque objects
    /// and the far walls of the see-through ones.
    /// </summary>
    private static void DrawBehind(in Matrix camera)
    {
        Target target = TargetOf(0, GLEnum.HalfFloat, 4);
        SetSampler("transmissionSamplerMap", 0, 1, target.Texture);
        var size = new Vector2(view->Width, view->Height);
        Set("transmissionSamplerSize", (float*)&size, 2);
        Set("fogColor", view->FogLinear);
        Begin(target.Buffer, view->Backdrop);
        foreach (var (i, _) in opaque) Draw(items[i], MaterialOf(items[i])->BehindShader, MaterialOf(items[i])->Side, camera);
        Resolve(target);
        bool walls = false;
        foreach (var (i, _) in transmissive)
        {
            if (MaterialOf(items[i])->BehindShader < 0) continue;
            walls = true;
            Draw(items[i], MaterialOf(items[i])->BehindShader, Back, camera);
        }
        if (walls) Resolve(target);
        Set("fogColor", view->Fog);
    }

    private static Target TargetOf(int id, GLEnum type, int samples)
    {
        int width = view->Width, height = view->Height;
        if (targets.TryGetValue(id, out var target))
        {
            if (target.Width == width && target.Height == height && target.Samples == samples) return target;
            gl.DeleteTexture(target.Texture);
            gl.DeleteRenderbuffer(target.Depth);
            gl.DeleteFramebuffer(target.Buffer);
            if (target.Samples > 0)
            {
                gl.DeleteRenderbuffer(target.Color);
                gl.DeleteFramebuffer(target.Output);
            }
        }
        GLEnum storage = type switch { GLEnum.HalfFloat => GLEnum.Rgba16f, GLEnum.Float => GLEnum.Rgba32f, _ => GLEnum.Rgba8 };
        targets[id] = target = new Target { Width = width, Height = height, Samples = samples, Texture = gl.GenTexture(), Buffer = gl.GenFramebuffer(), Depth = gl.GenRenderbuffer() };
        Edit(target.Texture);
        gl.TexImage2D(GLEnum.Texture2D, 0, (int)storage, (uint)width, (uint)height, 0, GLEnum.Rgba, type, null);
        gl.TexParameter(GLEnum.Texture2D, GLEnum.TextureMagFilter, (int)(id == 0 ? GLEnum.Linear : GLEnum.Nearest));
        gl.TexParameter(GLEnum.Texture2D, GLEnum.TextureMinFilter, (int)(id == 0 ? GLEnum.LinearMipmapLinear : GLEnum.Nearest));
        gl.TexParameter(GLEnum.Texture2D, GLEnum.TextureWrapS, (int)GLEnum.ClampToEdge);
        gl.TexParameter(GLEnum.Texture2D, GLEnum.TextureWrapT, (int)GLEnum.ClampToEdge);
        gl.BindRenderbuffer(GLEnum.Renderbuffer, target.Depth);
        gl.RenderbufferStorageMultisample(GLEnum.Renderbuffer, (uint)samples, GLEnum.DepthComponent24, (uint)width, (uint)height);
        gl.BindFramebuffer(GLEnum.Framebuffer, target.Buffer);
        gl.FramebufferRenderbuffer(GLEnum.Framebuffer, GLEnum.DepthAttachment, GLEnum.Renderbuffer, target.Depth);
        target.Output = target.Buffer;
        if (samples > 0)
        {
            target.Color = gl.GenRenderbuffer();
            gl.BindRenderbuffer(GLEnum.Renderbuffer, target.Color);
            gl.RenderbufferStorageMultisample(GLEnum.Renderbuffer, (uint)samples, storage, (uint)width, (uint)height);
            gl.FramebufferRenderbuffer(GLEnum.Framebuffer, GLEnum.ColorAttachment0, GLEnum.Renderbuffer, target.Color);
            target.Output = gl.GenFramebuffer();
            gl.BindFramebuffer(GLEnum.Framebuffer, target.Output);
        }
        gl.FramebufferTexture2D(GLEnum.Framebuffer, GLEnum.ColorAttachment0, GLEnum.Texture2D, target.Texture, 0);
        if (gl.CheckFramebufferStatus(GLEnum.Framebuffer) != GLEnum.FramebufferComplete) throw new InvalidOperationException("오프스크린 버퍼를 만들지 못했습니다.");
        return target;
    }

    private static void Resolve(Target target)
    {
        int width = target.Width, height = target.Height;
        gl.BindFramebuffer(GLEnum.DrawFramebuffer, target.Output);
        gl.BlitFramebuffer(0, 0, width, height, 0, 0, width, height, (uint)GLEnum.ColorBufferBit, GLEnum.Nearest);
        gl.BindFramebuffer(GLEnum.Framebuffer, target.Buffer);
        if (target != targets.GetValueOrDefault(0)) return;
        Edit(target.Texture);
        gl.GenerateMipmap(GLEnum.Texture2D);
        active = null; // Unit 0 may belong to the current program.
    }

    private static void Toggle(GLEnum capability, bool on)
    {
        if (on) gl.Enable(capability); else gl.Disable(capability);
    }

    private static void Cull(int side, bool mirrored)
    {
        Toggle(GLEnum.CullFace, side != Double);
        gl.CullFace(GLEnum.Back);
        gl.FrontFace(side == Back != mirrored ? GLEnum.CW : GLEnum.Ccw);
    }

    private static void SetState(int index, Material* material, int side, bool mirrored)
    {
        if (state == (index, side, mirrored)) return;
        state = (index, side, mirrored);
        Cull(side, mirrored);
        Toggle(GLEnum.Blend, material->Blend != 0);
        if (material->Blend != 0)
        {
            gl.BlendEquationSeparate((GLEnum)material->Equation, (GLEnum)material->EquationAlpha);
            gl.BlendFuncSeparate((GLEnum)material->Source, (GLEnum)material->Destination, (GLEnum)material->SourceAlpha, (GLEnum)material->DestinationAlpha);
        }
        Toggle(GLEnum.DepthTest, material->DepthTest != 0);
        gl.DepthFunc((GLEnum)material->DepthFunction);
        gl.DepthMask(material->DepthWrite != 0);
        bool color = material->ColorWrite != 0;
        gl.ColorMask(color, color, color, color);
        Toggle(GLEnum.PolygonOffsetFill, material->Offset != 0);
        if (material->Offset != 0) gl.PolygonOffset(material->OffsetFactor, material->OffsetUnits);
        Toggle(GLEnum.SampleAlphaToCoverage, material->Coverage != 0);
    }

    private static void Draw(in Item item, in Matrix camera)
    {
        Material* material = MaterialOf(item);
        if (material->BackShader < 0)
        {
            Draw(item, material->Shader, material->Side, camera);
            return;
        }
        // Transparent double-sided surfaces draw their far side first.
        Draw(item, material->BackShader, Back, camera);
        Draw(item, material->Shader, Front, camera);
    }

    private static void Draw(in Item item, int program, int side, in Matrix camera)
    {
        Material* material = MaterialOf(item);
        Shader shader = shaders[program];
        SetState(item.Material, material, side, item.Mode == (int)GLEnum.Triangles && item.World.Mirrors);
        Use(shader);
        Apply(shader, item.Material, material, camera, side == Back && material->Side != Back);
        Submit(shader, item, camera);
    }

    private static void Submit(Shader shader, in Item item, in Matrix camera)
    {
        float* numbers = stackalloc float[16];
        Matrix modelView = camera * item.World;
        if (shader.ModelView >= 0)
        {
            modelView.CopyTo(numbers);
            gl.UniformMatrix4(shader.ModelView, 1, false, numbers);
        }
        if (shader.Model >= 0)
        {
            item.World.CopyTo(numbers);
            gl.UniformMatrix4(shader.Model, 1, false, numbers);
        }
        if (shader.Normal >= 0)
        {
            modelView.CopyNormalTo(numbers);
            gl.UniformMatrix3(shader.Normal, 1, false, numbers);
        }
        if (shader.Receive >= 0) gl.Uniform1(shader.Receive, (item.Flags & Receives) != 0 ? 1 : 0);
        if (shader.Center >= 0)
        {
            Vector2 center = item.Center;
            gl.Uniform2(shader.Center, 1, (float*)&center);
        }

        Geometry shape = geometries[item.Shape];
        Bind(shader, shape);
        uint count = (uint)item.Count, instances = (uint)Math.Max(1, item.Instances);
        var mode = (GLEnum)item.Mode;
        if (shape.Index >= 0)
        {
            int width = shape.IndexType switch { GLEnum.UnsignedInt => 4, GLEnum.UnsignedShort => 2, _ => 1 };
            void* start = (void*)(item.Start * width);
            if (item.Instances >= 0) gl.DrawElementsInstanced(mode, count, shape.IndexType, start, instances);
            else gl.DrawElements(mode, count, shape.IndexType, start);
        }
        else if (item.Instances >= 0) gl.DrawArraysInstanced(mode, item.Start, count, instances);
        else gl.DrawArrays(mode, item.Start, count);
        calls++;
        if (mode == GLEnum.Triangles) triangles += (int)(count / 3 * instances);
    }

    // ── Visibility ───────────────────────────────────────────────────────────

    private static void SetFrustum(in Matrix screen)
    {
        for (int i = 0; i < 6; i++)
        {
            // Left and right, bottom and top, near and far come in pairs of rows w ± axis.
            int axis = i / 2, sign = i % 2 == 0 ? -1 : 1;
            var normal = new Point3(screen.E[3] + sign * screen.E[axis], screen.E[7] + sign * screen.E[axis + 4], screen.E[11] + sign * screen.E[axis + 8]);
            double scale = 1 / normal.Length;
            frustum[i] = (normal * scale, (screen.E[15] + sign * screen.E[axis + 12]) * scale);
        }
    }

    private static bool Visible(in Item item)
    {
        Point3 middle = item.World.Point(item.Middle);
        double radius = item.Radius * Math.Max(Math.Max(item.World.Column(0).Length, item.World.Column(1).Length), item.World.Column(2).Length);
        foreach (var (normal, constant) in frustum)
            if (normal.Dot(middle) + constant < -radius) return false;
        return true;
    }

    // ── Lights and shadows ───────────────────────────────────────────────────

    private static void PrepareLights(Light* lights, int count)
    {
        ref Matrix camera = ref view->Camera;
        int directional = 0, spot = 0, point = 0, hemisphere = 0, spotShadows = 0, directionalShadows = 0;
        for (int i = 0; i < count; i++)
            if (lights[i].Casts != 0) { if (lights[i].Kind == Spot) spotShadows++; else directionalShadows++; }
        Vector3 ambient = default;
        // Shadow casters take the first indices, which is what the shaders expect.
        for (int casts = 1; casts >= 0; casts--)
        for (int i = 0; i < count; i++)
        {
            ref Light light = ref lights[i];
            if (light.Casts != casts) continue;
            Point3 direction = camera.Direction(light.Position - light.Target);
            switch (light.Kind)
            {
                case Directional:
                    if (casts == 1) Shadow(ref light, "directionalLightShadows", "directionalShadowMap", "directionalShadowMatrix", directional, directionalShadows);
                    Set("directionalLights", directional, "direction", direction);
                    Set("directionalLights", directional++, "color", light.Color);
                    break;
                case Spot:
                    if (casts == 1) Shadow(ref light, "spotLightShadows", "spotShadowMap", "spotLightMatrix", spot, spotShadows);
                    Set("spotLights", spot, "position", camera.Point(light.Position));
                    Set("spotLights", spot, "direction", direction);
                    Set("spotLights", spot, "color", light.Color);
                    Set("spotLights", spot, "distance", light.Distance);
                    Set("spotLights", spot, "decay", light.Decay);
                    Set("spotLights", spot, "coneCos", light.Cone);
                    Set("spotLights", spot++, "penumbraCos", light.Penumbra);
                    break;
                case Point:
                    Set("pointLights", point, "position", camera.Point(light.Position));
                    Set("pointLights", point, "color", light.Color);
                    Set("pointLights", point, "distance", light.Distance);
                    Set("pointLights", point++, "decay", light.Decay);
                    break;
                case Hemisphere:
                    Set("hemisphereLights", hemisphere, "direction", camera.Direction(light.Position));
                    Set("hemisphereLights", hemisphere, "skyColor", light.Color);
                    Set("hemisphereLights", hemisphere++, "groundColor", light.Ground);
                    break;
                case Ambient: ambient += light.Color; break;
            }
        }
        Set("ambientLightColor", ambient);
    }

    private static void Shadow(ref Light light, string uniforms, string sampler, string matrices, int index, int total)
    {
        if (!shadowMaps.TryGetValue(light.Id, out var map)) shadowMaps[light.Id] = map = new ShadowMap { Texture = gl.GenTexture(), Buffer = gl.GenFramebuffer() };
        bool resized = map.Width != (int)light.Width || map.Height != (int)light.Height;
        if (resized)
        {
            (map.Width, map.Height) = ((int)light.Width, (int)light.Height);
            Edit(map.Texture);
            gl.TexImage2D(GLEnum.Texture2D, 0, (int)GLEnum.DepthComponent24, (uint)map.Width, (uint)map.Height, 0, GLEnum.DepthComponent, GLEnum.UnsignedInt, null);
            gl.TexParameter(GLEnum.Texture2D, GLEnum.TextureMinFilter, (int)GLEnum.Linear);
            gl.TexParameter(GLEnum.Texture2D, GLEnum.TextureMagFilter, (int)GLEnum.Linear);
            gl.TexParameter(GLEnum.Texture2D, GLEnum.TextureWrapS, (int)GLEnum.ClampToEdge);
            gl.TexParameter(GLEnum.Texture2D, GLEnum.TextureWrapT, (int)GLEnum.ClampToEdge);
            gl.TexParameter(GLEnum.Texture2D, GLEnum.TextureCompareMode, (int)GLEnum.CompareRefToTexture);
            gl.TexParameter(GLEnum.Texture2D, GLEnum.TextureCompareFunc, (int)GLEnum.Lequal);
            gl.BindFramebuffer(GLEnum.Framebuffer, map.Buffer);
            gl.FramebufferTexture2D(GLEnum.Framebuffer, GLEnum.DepthAttachment, GLEnum.Texture2D, map.Texture, 0);
        }
        if (view->Shadows != 0 || resized) Cast(light, map);
        Set(uniforms, index, "shadowIntensity", light.Intensity);
        Set(uniforms, index, "shadowBias", light.Bias);
        Set(uniforms, index, "shadowNormalBias", light.NormalBias);
        Set(uniforms, index, "shadowRadius", light.Radius);
        var size = new Vector2(light.Width, light.Height);
        Set(Field(uniforms, index, "shadowMapSize"), (float*)&size, 2);
        fixed (float* matrix = light.Shadow) Set(matrices, matrix, 16, index * 16, total * 16);
        SetSampler(sampler, index, total, map.Texture);
    }

    /// <summary>Draws the scene as the light sees it, keeping only the depth.</summary>
    private static void Cast(in Light light, ShadowMap map)
    {
        float* projection = stackalloc float[16];
        light.Projection.CopyTo(projection);
        gl.BindFramebuffer(GLEnum.Framebuffer, map.Buffer);
        gl.Viewport(0, 0, (uint)map.Width, (uint)map.Height);
        gl.DepthMask(true);
        gl.Clear((uint)GLEnum.DepthBufferBit);
        gl.Enable(GLEnum.DepthTest);
        gl.DepthFunc(GLEnum.Lequal);
        gl.Disable(GLEnum.Blend);
        gl.Disable(GLEnum.PolygonOffsetFill);
        gl.Disable(GLEnum.SampleAlphaToCoverage);
        SetFrustum(light.Projection * light.View);
        for (int i = 0; i < view->Items; i++)
        {
            ref Item item = ref items[i];
            if ((item.Flags & Casts) == 0 || (item.Flags & Culled) != 0 && !Visible(item)) continue;
            Material* material = MaterialOf(item);
            int planes = material->ClipShadows != 0 ? material->Planes : 0;
            bool cutout = material->Cutout != 0;
            Shader shader = DepthShader((item.Flags & Instanced) != 0, planes, material->Intersection != 0, cutout);
            Use(shader);
            gl.UniformMatrix4(shader.Projection, 1, false, projection);
            if (planes > 0 || cutout)
            {
                shader.Material = -1; // Clipping planes follow the light's view here.
                Apply(shader, item.Material, material, light.View);
            }
            // Casting back faces keeps a surface from shading itself.
            int side = material->ShadowSide >= 0 ? material->ShadowSide : material->Side switch { Front => Back, Back => Front, _ => Double };
            Cull(side, item.World.Mirrors);
            Submit(shader, item, light.View);
        }
    }

    private static Shader DepthShader(bool instanced, int planes, bool intersection, bool cutout)
    {
        int key = planes << 3 | (instanced ? 1 : 0) | (intersection ? 2 : 0) | (cutout ? 4 : 0);
        if (depthShaders.TryGetValue(key, out var shader)) return shader;
        string defines = "#version 300 es\n" + (instanced ? "#define INSTANCED\n" : "") + (cutout ? "#define CUTOUT\n" : "")
            + (planes > 0 ? $"#define PLANES {planes}\n" : "") + (intersection ? "#define JOIN &&\n#define START true\n" : "#define JOIN ||\n#define START false\n");
        return depthShaders[key] = Link(-1 - key, defines + """
            in vec3 position;
            uniform mat4 shadowProjection, modelViewMatrix;
            #ifdef INSTANCED
            in mat4 instanceMatrix;
            #endif
            #ifdef CUTOUT
            in vec2 uv;
            uniform mat3 mapTransform;
            out vec2 vUv;
            #endif
            out vec3 vToEye;
            void main() {
              vec4 at = vec4(position, 1.);
              #ifdef INSTANCED
              at = instanceMatrix * at;
              #endif
              #ifdef CUTOUT
              vUv = (mapTransform * vec3(uv, 1.)).xy;
              #endif
              at = modelViewMatrix * at;
              vToEye = -at.xyz;
              gl_Position = shadowProjection * at;
            }
            """, defines + """
            precision highp float;
            in vec3 vToEye;
            #ifdef PLANES
            uniform vec4 clippingPlanes[PLANES];
            #endif
            #ifdef CUTOUT
            in vec2 vUv;
            uniform sampler2D map;
            uniform float alphaTest, opacity;
            #endif
            void main() {
              #ifdef PLANES
              bool clipped = START;
              for (int i = 0; i < PLANES; i++) clipped = clipped JOIN dot(vToEye, clippingPlanes[i].xyz) > clippingPlanes[i].w;
              if (clipped) discard;
              #endif
              #ifdef CUTOUT
              if (texture(map, vUv).a * opacity < alphaTest) discard;
              #endif
            }
            """);
    }
}
