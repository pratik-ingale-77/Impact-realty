
const PROJECTS_API = "https://impact-realty-api.onrender.com";

let websiteProjects = [];

function escapeProjectHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);
}

function safeProjectImage(value) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

function renderProjectGroups(projects) {
  const host = document.getElementById("propertyCards");
  if (!host) return;

  if (!projects.length) {
    host.innerHTML = `
      <p class="muted">
        No projects found. Please contact Impact Realty for upcoming projects.
      </p>`;
    return;
  }

  host.innerHTML = projects.map(project => {
    const image = safeProjectImage(project.coverImage);

    const imageMarkup = image
      ? `<img class="project-cover-img" src="${escapeProjectHTML(image)}" alt="${escapeProjectHTML(project.name)} cover image" loading="lazy" onerror="this.style.display='none'">`
      : "";

    const flatCount = Number(project.flatCount || 0);

    return `
      <article class="card">
        <div class="photo">
          ${imageMarkup}
          <span class="tag">
            ${escapeProjectHTML(project.status || "PROJECT")}
          </span>
        </div>

        <div class="cardbody">
          <div class="meta">
            ${escapeProjectHTML(project.location || "Maharashtra")}
            · IMPACT REALTY PROJECT
          </div>

          <h3>${escapeProjectHTML(project.name)}</h3>

          <p class="muted" style="font-size:11px;margin:0 0 14px">
            ${escapeProjectHTML(
              project.description || "Explore this project and its available flats."
            )}
          </p>

          <div class="cardfoot">
            <span class="price">
              ${flatCount} ${flatCount === 1 ? "Flat" : "Flats"}
            </span>

            <a class="linkbtn"
               href="project.html?id=${encodeURIComponent(project._id)}">
              View Project ↗
            </a>
          </div>
        </div>
      </article>
    `;
  }).join("");
}

function filterProjects() {
  const location =
    document.getElementById("fLoc")?.value.trim().toLowerCase() || "";

  const filtered = websiteProjects.filter(project => {
    const projectLocation = String(project.location || "").toLowerCase();
    return !location || projectLocation === location;
  });

  renderProjectGroups(filtered);
}

async function loadProjects() {
  const host = document.getElementById("propertyCards");
  if (!host) return;

  host.innerHTML = '<p class="muted">Loading projects...</p>';

  try {
    const response = await fetch(`${PROJECTS_API}/api/projects`);

    if (!response.ok) {
      throw new Error("Could not load projects.");
    }

    const data = await response.json();

    if (!Array.isArray(data)) {
      throw new Error("Invalid project data.");
    }

    websiteProjects = data;
    filterProjects();

    const note = document.getElementById("propertyNote");
    if (note) {
      note.textContent =
        "Explore our projects and discover their available flats and facilities.";
    }
  } catch (error) {
    host.innerHTML = `
      <p class="muted">
        Projects are temporarily unavailable. Please try again later.
      </p>`;
  }
}

document.addEventListener("DOMContentLoaded", loadProjects);
