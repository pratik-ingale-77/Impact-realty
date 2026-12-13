
require("dotenv").config();

const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);

// Baseline security headers for API responses.
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("Strict-Transport-Security", "max-age=31536000");
  res.setHeader("X-Permitted-Cross-Domain-Policies", "none");
  res.setHeader("Cache-Control", "no-store");
  next();
});

const allowedOrigins = new Set(
  (process.env.ALLOWED_ORIGINS ||
    "https://pratik-ingale-77.github.io,http://localhost:5173,http://127.0.0.1:5173")
    .split(",")
    .map(origin => origin.trim())
    .filter(Boolean)
);

app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) {
      return callback(null, true);
    }
    return callback(new Error("Origin not allowed by CORS"));
  },
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
  maxAge: 86400
}));

app.use(express.json({ limit: "100kb" }));

const PORT = process.env.PORT || 5000;

// In-memory rate limits protect the single Render API instance from bursts.
// For multiple backend instances, move this store to a shared service.
function createRateLimiter({ windowMs, max, message }) {
  const buckets = new Map();

  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  }, 60000);
  cleanup.unref?.();

  return (req, res, next) => {
    if (req.method === "OPTIONS") return next();

    const key = req.ip || req.socket.remoteAddress || "unknown";
    const now = Date.now();
    let bucket = buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }

    bucket.count += 1;
    res.setHeader("RateLimit-Limit", String(max));
    res.setHeader("RateLimit-Remaining", String(Math.max(0, max - bucket.count)));
    res.setHeader("RateLimit-Reset", String(Math.ceil(bucket.resetAt / 1000)));

    if (bucket.count > max) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
      return res.status(429).json({ message });
    }

    next();
  };
}

const apiLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 240,
  message: "Too many requests. Please try again later."
});
const loginLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: "Too many sign-in attempts. Please wait 15 minutes before trying again."
});
const uploadLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  max: 20,
  message: "Upload limit reached. Please try again later."
});

app.use("/api", apiLimiter);

// PROJECT MODEL
const projectSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  location: { type: String, required: true },
  status: {
    type: String,
    enum: ["Upcoming", "Under Construction", "Ready to Move", "Completed"],
    default: "Under Construction"
  },
  description: String,
  coverImage: String,
  gallery: [mongoose.Schema.Types.Mixed],
  amenities: [{
    name: { type: String, required: true },
    description: String,
    image: String
  }]
}, { timestamps: true });

// PROPERTY / FLAT MODEL
const propertySchema = new mongoose.Schema({
  title: { type: String, required: true },
  projectId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Project",
    default: null
  },
  location: { type: String, required: true },
  type: {
    type: String,
    enum: ["Apartment", "Commercial"],
    required: true
  },
  status: {
    type: String,
    enum: ["Available", "Ready to Move", "Under Construction", "Sold"],
    default: "Available"
  },
  price: { type: Number, required: true },
  priceText: String,
  bhk: String,
  area: String,
  image: String,
  description: String,
  amenities: [String],
  featured: { type: Boolean, default: false }
}, { timestamps: true });

const enquirySchema = new mongoose.Schema({
  name: { type: String, required: true },
  phone: { type: String, required: true },
  email: String,
  interest: String,
  propertyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Property",
    default: null
  },
  visitDate: String,
  callbackTime: String,
  message: { type: String, maxlength: 2000 },
  consentGiven: { type: Boolean, required: true, default: false },
  consentAt: Date,
  status: { type: String, default: "New" }
}, { timestamps: true });

const Project = mongoose.model("Project", projectSchema);
const Property = mongoose.model("Property", propertySchema);
const Enquiry = mongoose.model("Enquiry", enquirySchema);

// ADMIN AUTHENTICATION
function adminOnly(req, res, next) {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";

  if (!token) {
    return res.status(401).json({ message: "Admin login required" });
  }

  try {
    req.admin = jwt.verify(token, process.env.JWT_SECRET);
    if (req.admin.role !== "admin") {
      return res.status(403).json({ message: "Admin access required" });
    }
    next();
  } catch {
    return res.status(401).json({ message: "Invalid or expired login" });
  }
}

app.get("/", (req, res) => {
  res.json({ message: "Impact Realty API is running" });
});

// IMAGE STORAGE: MongoDB GridFS
const multer = require("multer");
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ["image/jpeg", "image/png", "image/webp", "image/gif"];
    if (!allowed.includes(file.mimetype)) return cb(new Error("Only JPG, PNG, WEBP or GIF images are allowed."));
    cb(null, true);
  }
});

function imageBucket() {
  if (!mongoose.connection.db) throw new Error("Database is not connected");
  return new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: "impactImages" });
}

function hasValidImageSignature(buffer, mimeType) {
  if (!buffer || buffer.length < 12) return false;

  if (mimeType === "image/jpeg") {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === "image/png") {
    return buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  }
  if (mimeType === "image/gif") {
    const signature = buffer.subarray(0, 6).toString("ascii");
    return signature === "GIF87a" || signature === "GIF89a";
  }
  if (mimeType === "image/webp") {
    return buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
      buffer.subarray(8, 12).toString("ascii") === "WEBP";
  }
  return false;
}

// ADMIN: UPLOAD IMAGE DIRECTLY FROM DEVICE
app.post("/api/uploads", adminOnly, uploadLimiter, upload.single("image"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ message: "Choose an image first." });
    if (!hasValidImageSignature(req.file.buffer, req.file.mimetype)) {
      return res.status(400).json({ message: "The uploaded file is not a valid supported image." });
    }
    const bucket = imageBucket();
    const stream = bucket.openUploadStream(req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_"), {
      contentType: req.file.mimetype,
      metadata: { uploadedAt: new Date() }
    });
    stream.end(req.file.buffer);
    stream.on("error", error => res.status(500).json({ message: "Image upload failed: " + error.message }));
    stream.on("finish", () => res.status(201).json({ id: String(stream.id), url: "/api/uploads/" + stream.id }));
  } catch (error) {
    res.status(500).json({ message: "Image upload failed: " + error.message });
  }
});

// PUBLIC: SERVE STORED IMAGE
app.get("/api/uploads/:id", async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).end();
    const bucket = imageBucket();
    const id = new mongoose.mongo.ObjectId(req.params.id);
    const files = await bucket.find({ _id: id }).toArray();
    if (!files.length) return res.status(404).end();
    res.set("Content-Type", files[0].contentType || "application/octet-stream");
    res.set("Cache-Control", "public, max-age=31536000, immutable");
    bucket.openDownloadStream(id).on("error", () => res.destroy()).pipe(res);
  } catch (error) {
    res.status(500).end();
  }
});

// ADMIN LOGIN
app.post("/api/admin/login", loginLimiter, (req, res) => {
  const { email, password } = req.body || {};

  if (
    !process.env.ADMIN_EMAIL ||
    !process.env.ADMIN_PASSWORD ||
    !process.env.JWT_SECRET
  ) {
    return res.status(500).json({
      message: "Admin environment settings are missing"
    });
  }

  const suppliedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
  const configuredEmail = process.env.ADMIN_EMAIL.trim().toLowerCase();
  const suppliedPassword = typeof password === "string" ? password : "";
  const suppliedHash = crypto.createHash("sha256").update(suppliedPassword).digest();
  const configuredHash = crypto.createHash("sha256").update(process.env.ADMIN_PASSWORD).digest();
  const passwordMatches = crypto.timingSafeEqual(suppliedHash, configuredHash);

  if (!suppliedEmail || suppliedEmail !== configuredEmail || !passwordMatches) {
    return res.status(401).json({
      message: "Incorrect email or password"
    });
  }

  const token = jwt.sign(
    { role: "admin", email: configuredEmail },
    process.env.JWT_SECRET,
    { expiresIn: "2h" }
  );

  res.json({ token, message: "Login successful" });
});

// PUBLIC: ALL PROJECTS WITH FLAT COUNTS
app.get("/api/projects", async (req, res) => {
  try {
    const projects = await Project.find()
      .sort({ createdAt: -1 })
      .lean();

    const counts = await Property.aggregate([
      { $match: { projectId: { $ne: null } } },
      {
        $group: {
          _id: "$projectId",
          count: { $sum: 1 }
        }
      }
    ]);

    const countMap = new Map(
      counts.map(item => [String(item._id), item.count])
    );

    res.json(projects.map(project => ({
      ...project,
      flatCount: countMap.get(String(project._id)) || 0
    })));
  } catch (error) {
    res.status(500).json({ message: "Could not load projects" });
  }
});

// PUBLIC: ONE PROJECT WITH ITS FLATS
app.get("/api/projects/:id", async (req, res) => {
  try {
    const project = await Project.findById(req.params.id).lean();

    if (!project) {
      return res.status(404).json({ message: "Project not found" });
    }

    const flats = await Property.find({
      projectId: project._id
    }).sort({ createdAt: -1 });

    res.json({ ...project, flats });
  } catch (error) {
    res.status(400).json({ message: "Invalid project ID" });
  }
});

// ADMIN: CREATE PROJECT
app.post("/api/projects", adminOnly, async (req, res) => {
  try {
    const project = await Project.create({
      name: req.body.name,
      location: req.body.location,
      status: req.body.status,
      description: req.body.description,
      coverImage: req.body.coverImage,
      gallery: Array.isArray(req.body.gallery) ? req.body.gallery : [],
      amenities: Array.isArray(req.body.amenities) ? req.body.amenities : []
    });

    res.status(201).json(project);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

// ADMIN: UPDATE PROJECT
app.put("/api/projects/:id", adminOnly, async (req, res) => {
  try {
    const project = await Project.findByIdAndUpdate(
      req.params.id,
      {
        name: req.body.name,
        location: req.body.location,
        status: req.body.status,
        description: req.body.description,
        coverImage: req.body.coverImage,
        gallery: Array.isArray(req.body.gallery) ? req.body.gallery : [],
        amenities: Array.isArray(req.body.amenities) ? req.body.amenities : []
      },
      { new: true, runValidators: true }
    );

    if (!project) {
      return res.status(404).json({ message: "Project not found" });
    }

    res.json(project);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

// ADMIN: DELETE EMPTY PROJECT
app.delete("/api/projects/:id", adminOnly, async (req, res) => {
  try {
    const hasFlats = await Property.exists({
      projectId: req.params.id
    });

    if (hasFlats) {
      return res.status(409).json({
        message: "This project contains flats. Delete or move its flats first."
      });
    }

    const project = await Project.findByIdAndDelete(req.params.id);

    if (!project) {
      return res.status(404).json({ message: "Project not found" });
    }

    res.json({ message: "Project deleted" });
  } catch (error) {
    res.status(400).json({ message: "Invalid project ID" });
  }
});

// PUBLIC: LIST PROPERTIES / FLATS
app.get("/api/properties", async (req, res) => {
  try {
    const filter = {};

    if (req.query.projectId) {
      filter.projectId = req.query.projectId;
    }

    if (req.query.location) {
      const locations = { badlapur: "Badlapur", ambernath: "Ambernath" };
      const locationKey = String(req.query.location).trim().toLowerCase();
      if (!locations[locationKey]) {
        return res.status(400).json({ message: "Unsupported location filter." });
      }
      filter.location = locations[locationKey];
    }

    if (req.query.type) {
      if (!["Apartment", "Commercial"].includes(req.query.type)) {
        return res.status(400).json({ message: "Unsupported property type filter." });
      }
      filter.type = req.query.type;
    }

    if (req.query.status) {
      const allowedStatuses = ["Available", "Ready to Move", "Under Construction", "Sold"];
      if (!allowedStatuses.includes(req.query.status)) {
        return res.status(400).json({ message: "Unsupported property status filter." });
      }
      filter.status = req.query.status;
    }

    if (req.query.maxPrice !== undefined) {
      const maxPrice = Number(req.query.maxPrice);
      if (!Number.isFinite(maxPrice) || maxPrice < 0) {
        return res.status(400).json({ message: "Invalid maximum price filter." });
      }
      filter.price = { $lte: maxPrice };
    }

    const properties = await Property.find(filter)
      .sort({ featured: -1, createdAt: -1 });

    res.json(properties);
  } catch (error) {
    res.status(500).json({ message: "Could not load properties" });
  }
});

// PUBLIC: ONE PROPERTY
app.get("/api/properties/:id", async (req, res) => {
  try {
    const property = await Property.findById(req.params.id);

    if (!property) {
      return res.status(404).json({ message: "Property not found" });
    }

    res.json(property);
  } catch {
    res.status(400).json({ message: "Invalid property ID" });
  }
});

// ADMIN: ADD PROPERTY / FLAT
app.post("/api/properties", adminOnly, async (req, res) => {
  try {
    const property = await Property.create(req.body);
    res.status(201).json(property);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

// ADMIN: EDIT PROPERTY / FLAT
app.put("/api/properties/:id", adminOnly, async (req, res) => {
  try {
    const property = await Property.findByIdAndUpdate(
      req.params.id,
      req.body,
      { new: true, runValidators: true }
    );

    if (!property) {
      return res.status(404).json({ message: "Property not found" });
    }

    res.json(property);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

// ADMIN: DELETE PROPERTY / FLAT
app.delete("/api/properties/:id", adminOnly, async (req, res) => {
  try {
    const property = await Property.findByIdAndDelete(req.params.id);

    if (!property) {
      return res.status(404).json({ message: "Property not found" });
    }

    res.json({ message: "Property deleted" });
  } catch {
    res.status(400).json({ message: "Invalid property ID" });
  }
});

// PUBLIC ENQUIRIES DISABLED: the website no longer collects visitor contact details.
app.post("/api/enquiries", (req, res) => {
  res.status(410).json({ message: "Online enquiries are currently disabled." });
});

// ADMIN: VIEW ENQUIRIES
app.get("/api/enquiries", adminOnly, async (req, res) => {
  try {
    const enquiries = await Enquiry.find().sort({ createdAt: -1 });
    res.json(enquiries);
  } catch {
    res.status(500).json({ message: "Could not load enquiries" });
  }
});

// ADMIN: UPDATE ENQUIRY
app.patch("/api/enquiries/:id", adminOnly, async (req, res) => {
  try {
    const enquiry = await Enquiry.findByIdAndUpdate(
      req.params.id,
      { status: req.body.status },
      { new: true, runValidators: true }
    );

    if (!enquiry) {
      return res.status(404).json({ message: "Enquiry not found" });
    }

    res.json(enquiry);
  } catch {
    res.status(400).json({ message: "Could not update enquiry" });
  }
});

// Return safe errors for blocked browser origins and upload middleware failures.
app.use((error, req, res, next) => {
  if (error && error.message === "Origin not allowed by CORS") {
    return res.status(403).json({ message: "This website origin is not allowed." });
  }
  if (error instanceof multer.MulterError) {
    const message = error.code === "LIMIT_FILE_SIZE"
      ? "Image must be 8 MB or smaller."
      : "The image upload could not be processed.";
    return res.status(400).json({ message });
  }
  if (error && error.message && error.message.startsWith("Only JPG, PNG, WEBP or GIF")) {
    return res.status(400).json({ message: error.message });
  }
  console.error("Unhandled API error:", error.message);
  return res.status(500).json({ message: "The server could not complete the request." });
});

// DATABASE CONNECTION
async function start() {
  if (!process.env.MONGODB_URI) {
    console.error("Missing MONGODB_URI in environment settings");
    process.exit(1);
  }

  await mongoose.connect(process.env.MONGODB_URI);
  console.log("MongoDB connected");

  app.listen(PORT, () => {
    console.log(`Impact Realty API running on port ${PORT}`);
  });
}

start().catch(error => {
  console.error("Backend could not start:", error.message);
  process.exit(1);
});

