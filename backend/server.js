
require("dotenv").config();

const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const jwt = require("jsonwebtoken");

const app = express();
app.disable("x-powered-by");

// Baseline security headers for API responses.
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  next();
});

app.use(cors());
app.use(express.json({ limit: "2mb" }));

const PORT = process.env.PORT || 5000;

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

// ADMIN: UPLOAD IMAGE DIRECTLY FROM DEVICE
app.post("/api/uploads", adminOnly, upload.single("image"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ message: "Choose an image first." });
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
app.post("/api/admin/login", (req, res) => {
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

  if (
    email !== process.env.ADMIN_EMAIL ||
    password !== process.env.ADMIN_PASSWORD
  ) {
    return res.status(401).json({
      message: "Incorrect email or password"
    });
  }

  const token = jwt.sign(
    { role: "admin", email },
    process.env.JWT_SECRET,
    { expiresIn: "7d" }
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
      filter.location = new RegExp(
        `^${req.query.location}$`, "i"
      );
    }

    if (req.query.type) filter.type = req.query.type;
    if (req.query.status) filter.status = req.query.status;

    if (req.query.maxPrice) {
      filter.price = { $lte: Number(req.query.maxPrice) };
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

// PUBLIC: SEND ENQUIRY
app.post("/api/enquiries", async (req, res) => {
  try {
    const body = req.body || {};
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const phone = typeof body.phone === "string" ? body.phone.trim() : "";
    const message = typeof body.message === "string" ? body.message.trim() : "";

    if (!name || name.length > 100) {
      return res.status(400).json({ message: "Enter a valid name (up to 100 characters)." });
    }

    if (!/^\+?[0-9\s()-]{7,20}$/.test(phone)) {
      return res.status(400).json({ message: "Enter a valid phone number." });
    }

    if (message.length > 2000) {
      return res.status(400).json({ message: "Message must be 2000 characters or fewer." });
    }

    if (body.consent !== true) {
      return res.status(400).json({ message: "Please agree to the privacy notice before sending your enquiry." });
    }

    const enquiry = await Enquiry.create({
      name,
      phone,
      email: typeof body.email === "string" ? body.email.trim().slice(0, 254) : undefined,
      interest: typeof body.interest === "string" ? body.interest.trim().slice(0, 100) : undefined,
      propertyId: body.propertyId || null,
      visitDate: typeof body.visitDate === "string" ? body.visitDate.slice(0, 40) : undefined,
      callbackTime: typeof body.callbackTime === "string" ? body.callbackTime.slice(0, 40) : undefined,
      message,
      consentGiven: true,
      consentAt: new Date()
    });

    res.status(201).json({
      message: "Enquiry received",
      enquiryId: enquiry._id
    });
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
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

