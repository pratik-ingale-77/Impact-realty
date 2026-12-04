
const PROJECTS_API = "https://impact-realty-api.onrender.com";

let websiteProjects = [];

function projectEscape(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&":"&amp;",
    "<":"&lt;",
    ">":"&gt;",
    '"':"&quot;",
    "'":"&#39;"
  })[char]);
}

function projectImage(url) {
  try {
    const parsed = new URL(url);
    return ["http:","https:"].includes(parsed.protocol) ? parsed.href : "";
  } catch {
    return "";
  }
}

async function loadProjects() {
  const host = document.getElementById("propertyCards");
  if (!host) return;

  host.innerHTML = '<p class="muted">Loading projects...</p>';

  try {
    const response = await fetch(`${PROJECTS_API}/api/projects`);
    if (!response.ok) throw new Error("Could not load projects.");

    websiteProjects = await response.json();
    renderProjectGroups(websiteProjects);
  } catch (error) {
    host.innerHTML = '<p class="muted">Projects are temporarily unavailable. Please try again later.</p>';
  }
}

function renderProjectGroups(projects) {
  const host = document.getElementById("propertyCards");
  if (!host) return;

  if (!projects.length) {
    host.innerHTML = '<p class="muted">New projects will be listed here soon. Contact our team for details.</p>';
    return;
  }

  host.innerHTML = projects.map(project => {
    const image = projectImage(project.coverImage);
    const background = image
      ? `background-image:url('${projectEscape(image)}')`
      : "background:linear-gradient(135deg,#302718,#11120f)";

    return `
      <article class="card">
        <div class="photo" style="${background}">
          <span class="tag">${projectEscape(project.status || "PROJECT")}</span>
        </div>
        <div class="cardbody">
          <div class="meta">${projectEscape(project.location || "MAHARASHTRA")} · RESIDENTIAL PROJECT</div>
          <h3>${projectEscape(project.name)}</h3>
          <p class="muted" style="font-size:11px;margin:0 0 14px">
            ${projectEscape(project.description || "Explore this project and its available flats.")}
          </p>
          <div class="cardfoot">
            <span class="price">${Number(project.flatCount || 0)} Flats</span>
            <a class="linkbtn" href="project.html?id=${encodeURIComponent(project._id)}">View Project ↗</a>
          </div>
        </div>
      </article>
    `;
  }).join("");
}

function filterProjects() {
  const location = document.getElementById("fLoc")?.value || "";
  const filtered = websiteProjects.filter(project =>
    !location || project.location === location
  );

  renderProjectGroups(filtered);
}

document.addEventListener("DOMContentLoaded", loadProjects);
