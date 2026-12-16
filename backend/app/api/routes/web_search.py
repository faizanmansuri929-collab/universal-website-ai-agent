import uuid
import datetime
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, BackgroundTasks
from sqlalchemy.orm import Session
from app.core.database import SessionLocal
from app.models.schemas import (
    CollegeWebSearchProjectDB, CollegeWebSourceDB, CollegeWebSearchCacheDB,
    CreateCollegeProjectRequest, CollegeProjectResponse,
    CollegeSourceSchema, CollegeSourceCreate, CollegeSourcesBulkCreate,
    BulkAddSourcesResponse, CollegeSourceUpdate, RebuildSourcesResponse,
    CollegeChatRequest, CollegeChatResponse,
    WebSearchChatRequest, WebSearchChatResponse,
    WebSearchSourceSchema, WebSearchSourceCreate, WebSearchSourceUpdate,
    WebSearchConfigSchema, WebSearchConfigUpdate,
    WebSearchTestRequest, WebSearchTestResponse
)
from app.services.web_search.allowlist import (
    seed_poornima_allowlist, is_allowed_domain_url
)
from app.services.web_search.sitemap_parser import (
    ingest_college_sitemap_project, rebuild_college_project_sources,
    extract_base_domain, clean_and_normalize_url, slug_to_title_and_category
)
from app.services.web_search.generator import (
    generate_college_web_search_answer, generate_poornima_web_search_answer
)
from app.services.web_search.search_engine import select_and_fetch_college_sources

router = APIRouter(prefix="/web-search", tags=["College Web Search"])

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


# --- Generic Multi-College Project Endpoints ---

@router.post("/projects", response_model=CollegeProjectResponse)
async def create_college_project(
    payload: CreateCollegeProjectRequest,
    db: Session = Depends(get_db)
):
    """
    Creates a new College Web Search Project from a Sitemap URL:
    1. Validates and parses sitemap.xml (supports sitemap indexes & child XMLs).
    2. Discovers all valid HTML/PDF URLs.
    3. Saves approved source inventory in database.
    """
    sitemap_url = payload.sitemap_url.strip()
    domain = extract_base_domain(sitemap_url)
    if not domain:
        raise HTTPException(status_code=400, detail="Invalid sitemap URL: Could not resolve base domain.")

    college_name = (payload.college_name or domain.split(".")[0].capitalize() + " University").strip()
    project_id = f"proj_{uuid.uuid4().hex[:8]}"

    try:
        project = await ingest_college_sitemap_project(
            project_id=project_id,
            college_name=college_name,
            sitemap_url=sitemap_url,
            db=db,
            max_sources=payload.max_sources_per_query or 3,
            institute_type=payload.institute_type or "college"
        )
        return project
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to process sitemap: {str(e)}")


@router.get("/projects", response_model=List[CollegeProjectResponse])
def list_college_projects(db: Session = Depends(get_db)):
    """Lists all created College Web Search projects."""
    projects = db.query(CollegeWebSearchProjectDB).order_by(CollegeWebSearchProjectDB.created_at.desc()).all()
    if not projects:
        seed_poornima_allowlist(db)
        projects = db.query(CollegeWebSearchProjectDB).order_by(CollegeWebSearchProjectDB.created_at.desc()).all()
    return projects


@router.get("/projects/{project_id}", response_model=CollegeProjectResponse)
def get_college_project(project_id: str, db: Session = Depends(get_db)):
    """Gets details and source statistics for a specific college project."""
    project = db.query(CollegeWebSearchProjectDB).filter(CollegeWebSearchProjectDB.id == project_id).first()
    if not project and project_id == "proj_poornima":
        seed_poornima_allowlist(db)
        project = db.query(CollegeWebSearchProjectDB).filter(CollegeWebSearchProjectDB.id == project_id).first()
    if not project:
        raise HTTPException(status_code=404, detail="College project not found.")
    return project


@router.post("/projects/{project_id}/rebuild", response_model=RebuildSourcesResponse)
async def rebuild_project_sources(project_id: str, db: Session = Depends(get_db)):
    """
    Manually re-reads the sitemap, diffs URLs, adds new pages, and updates the approved source list.
    """
    seed_poornima_allowlist(db)
    try:
        res = await rebuild_college_project_sources(project_id, db)
        return RebuildSourcesResponse(**res)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to rebuild sources: {str(e)}")


@router.get("/projects/{project_id}/sources", response_model=List[CollegeSourceSchema])
def list_project_sources(
    project_id: str,
    category: Optional[str] = None,
    search: Optional[str] = None,
    source_type: Optional[str] = None,
    db: Session = Depends(get_db)
):
    """Lists all approved URLs for a specific college project with filtering."""
    seed_poornima_allowlist(db)
    query = db.query(CollegeWebSourceDB).filter(CollegeWebSourceDB.project_id == project_id)

    if category and category != "All":
        query = query.filter(CollegeWebSourceDB.category == category)
    if source_type and source_type != "All":
        query = query.filter(CollegeWebSourceDB.source_type == source_type)
    if search:
        term = f"%{search.strip()}%"
        query = query.filter(
            (CollegeWebSourceDB.title.ilike(term)) |
            (CollegeWebSourceDB.url.ilike(term)) |
            (CollegeWebSourceDB.category.ilike(term))
        )

    sources = query.order_by(CollegeWebSourceDB.category, CollegeWebSourceDB.title).all()
    return sources


@router.post("/projects/{project_id}/sources", response_model=CollegeSourceSchema)
def add_project_source(
    project_id: str,
    payload: CollegeSourceCreate,
    db: Session = Depends(get_db)
):
    """Manually adds a single URL to a project's approved sitemap inventory."""
    seed_poornima_allowlist(db)
    project = db.query(CollegeWebSearchProjectDB).filter(CollegeWebSearchProjectDB.id == project_id).first()
    if not project:
        raise HTTPException(status_code=404, detail="College project not found.")

    raw_url = (payload.url or "").strip()
    if not raw_url:
        raise HTTPException(status_code=400, detail="URL is required.")
    if not raw_url.startswith(("http://", "https://")):
        raw_url = f"https://{raw_url}"

    cleaned = clean_and_normalize_url(raw_url, project.base_domain)
    if not cleaned:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid URL or domain mismatch. URL must belong to '{project.base_domain}'."
        )

    cleaned_url, source_type = cleaned
    now = datetime.datetime.utcnow()

    existing = db.query(CollegeWebSourceDB).filter(
        CollegeWebSourceDB.project_id == project_id,
        CollegeWebSourceDB.url == cleaned_url
    ).first()

    if existing:
        if existing.is_enabled == 0:
            existing.is_enabled = 1
            if payload.title and payload.title.strip():
                existing.title = payload.title.strip()
            if payload.category and payload.category.strip():
                existing.category = payload.category.strip()
            db.commit()
            db.refresh(existing)
            project.active_urls = db.query(CollegeWebSourceDB).filter(
                CollegeWebSourceDB.project_id == project_id,
                CollegeWebSourceDB.is_enabled == 1
            ).count()
            project.updated_at = now
            db.commit()
            return existing
        raise HTTPException(status_code=409, detail="This URL is already in the project sitemap inventory.")

    inferred_title, inferred_category = slug_to_title_and_category(
        cleaned_url,
        getattr(project, "institute_type", "college") or "college"
    )
    final_title = payload.title.strip() if payload.title and payload.title.strip() else inferred_title
    final_category = payload.category.strip() if payload.category and payload.category.strip() else inferred_category

    new_source = CollegeWebSourceDB(
        id=f"src_{uuid.uuid4().hex[:8]}",
        project_id=project_id,
        url=cleaned_url,
        title=final_title,
        category=final_category,
        source_type=source_type,
        is_enabled=1,
        content_snippet=f"Manually added: {final_category}",
        discovered_at=now
    )
    db.add(new_source)
    db.commit()
    db.refresh(new_source)

    total_count = db.query(CollegeWebSourceDB).filter(CollegeWebSourceDB.project_id == project_id).count()
    active_count = db.query(CollegeWebSourceDB).filter(
        CollegeWebSourceDB.project_id == project_id,
        CollegeWebSourceDB.is_enabled == 1
    ).count()
    project.total_urls = total_count
    project.active_urls = active_count
    project.updated_at = now

    # Clear cached answers for this project so new queries immediately use the added URL
    db.query(CollegeWebSearchCacheDB).filter(CollegeWebSearchCacheDB.project_id == project_id).delete()
    db.commit()

    return new_source


@router.post("/projects/{project_id}/sources/bulk", response_model=BulkAddSourcesResponse)
def add_project_sources_bulk(
    project_id: str,
    payload: CollegeSourcesBulkCreate,
    db: Session = Depends(get_db)
):
    """Manually adds multiple URLs at once to a project's approved sitemap inventory."""
    seed_poornima_allowlist(db)
    project = db.query(CollegeWebSearchProjectDB).filter(CollegeWebSearchProjectDB.id == project_id).first()
    if not project:
        raise HTTPException(status_code=404, detail="College project not found.")

    raw_list = [u.strip() for u in (payload.urls or []) if u and u.strip()]
    if not raw_list:
        raise HTTPException(status_code=400, detail="Please provide at least one URL.")

    existing_sources = db.query(CollegeWebSourceDB).filter(
        CollegeWebSourceDB.project_id == project_id
    ).all()
    existing_map = {s.url: s for s in existing_sources}

    institute_type = getattr(project, "institute_type", "college") or "college"
    category_override = payload.category.strip() if payload.category and payload.category.strip() else None
    now = datetime.datetime.utcnow()

    seen_in_batch = set()
    new_sources = []
    added_count = 0
    re_enabled_count = 0
    skipped_duplicate_count = 0
    invalid_urls = []

    for raw in raw_list:
        candidate = raw if raw.startswith(("http://", "https://")) else f"https://{raw}"
        cleaned = clean_and_normalize_url(candidate, project.base_domain)
        if not cleaned:
            invalid_urls.append(raw)
            continue

        cleaned_url, source_type = cleaned
        if cleaned_url in seen_in_batch:
            skipped_duplicate_count += 1
            continue
        seen_in_batch.add(cleaned_url)

        existing = existing_map.get(cleaned_url)
        if existing:
            if existing.is_enabled == 0:
                existing.is_enabled = 1
                if category_override:
                    existing.category = category_override
                re_enabled_count += 1
            else:
                skipped_duplicate_count += 1
            continue

        inferred_title, inferred_category = slug_to_title_and_category(cleaned_url, institute_type)
        final_category = category_override or inferred_category

        new_sources.append(
            CollegeWebSourceDB(
                id=f"src_{uuid.uuid4().hex[:8]}",
                project_id=project_id,
                url=cleaned_url,
                title=inferred_title,
                category=final_category,
                source_type=source_type,
                is_enabled=1,
                content_snippet=f"Manually added: {final_category}",
                discovered_at=now
            )
        )
        added_count += 1

    if new_sources:
        db.bulk_save_objects(new_sources)

    if new_sources or re_enabled_count > 0:
        db.commit()

    total_count = db.query(CollegeWebSourceDB).filter(CollegeWebSourceDB.project_id == project_id).count()
    active_count = db.query(CollegeWebSourceDB).filter(
        CollegeWebSourceDB.project_id == project_id,
        CollegeWebSourceDB.is_enabled == 1
    ).count()

    if new_sources or re_enabled_count > 0:
        project.total_urls = total_count
        project.active_urls = active_count
        project.updated_at = now
        db.query(CollegeWebSearchCacheDB).filter(CollegeWebSearchCacheDB.project_id == project_id).delete()
        db.commit()

    parts = []
    if added_count:
        parts.append(f"{added_count} added")
    if re_enabled_count:
        parts.append(f"{re_enabled_count} re-enabled")
    if skipped_duplicate_count:
        parts.append(f"{skipped_duplicate_count} already existed")
    if invalid_urls:
        parts.append(f"{len(invalid_urls)} skipped (invalid or not on {project.base_domain})")

    return BulkAddSourcesResponse(
        added_count=added_count,
        skipped_duplicate_count=skipped_duplicate_count,
        re_enabled_count=re_enabled_count,
        invalid_count=len(invalid_urls),
        invalid_urls=invalid_urls[:10],
        total_urls=total_count,
        active_urls=active_count,
        message=" • ".join(parts) if parts else "No URLs processed."
    )


@router.put("/projects/{project_id}/sources/{source_id}", response_model=CollegeSourceSchema)
def update_project_source(
    project_id: str,
    source_id: str,
    payload: CollegeSourceUpdate,
    db: Session = Depends(get_db)
):
    """Enables, disables, or updates an individual approved source."""
    source = db.query(CollegeWebSourceDB).filter(
        CollegeWebSourceDB.project_id == project_id,
        CollegeWebSourceDB.id == source_id
    ).first()

    if not source:
        raise HTTPException(status_code=404, detail="Source not found.")

    if payload.title is not None:
        source.title = payload.title
    if payload.category is not None:
        source.category = payload.category
    if payload.is_enabled is not None:
        source.is_enabled = 1 if payload.is_enabled else 0

    db.commit()
    db.refresh(source)

    # Update project active counts
    active_count = db.query(CollegeWebSourceDB).filter(
        CollegeWebSourceDB.project_id == project_id,
        CollegeWebSourceDB.is_enabled == 1
    ).count()
    project = db.query(CollegeWebSearchProjectDB).filter(CollegeWebSearchProjectDB.id == project_id).first()
    if project:
        project.active_urls = active_count
        db.commit()

    return source


@router.delete("/projects/{project_id}/sources/{source_id}")
def delete_project_source(
    project_id: str,
    source_id: str,
    db: Session = Depends(get_db)
):
    """Deletes an URL from the project allowlist."""
    source = db.query(CollegeWebSourceDB).filter(
        CollegeWebSourceDB.project_id == project_id,
        CollegeWebSourceDB.id == source_id
    ).first()

    if not source:
        raise HTTPException(status_code=404, detail="Source not found.")

    db.delete(source)
    db.commit()

    # Update project counts
    total_count = db.query(CollegeWebSourceDB).filter(CollegeWebSourceDB.project_id == project_id).count()
    active_count = db.query(CollegeWebSourceDB).filter(
        CollegeWebSourceDB.project_id == project_id,
        CollegeWebSourceDB.is_enabled == 1
    ).count()
    project = db.query(CollegeWebSearchProjectDB).filter(CollegeWebSearchProjectDB.id == project_id).first()
    if project:
        project.total_urls = total_count
        project.active_urls = active_count
        db.commit()

    return {"message": "Source removed from project allowlist.", "id": source_id}


@router.post("/projects/{project_id}/chat", response_model=CollegeChatResponse)
async def chat_with_college_project(
    project_id: str,
    request: CollegeChatRequest,
    db: Session = Depends(get_db)
):
    """
    Project-Specific College Web Search Chat Inference:
    1. Understands query intent for this specific college.
    2. OpenAI decides 1-3 best URLs from this project's sitemap inventory.
    3. Fetches live web data from those URLs.
    4. Generates grounded answer with official citations.
    """
    seed_poornima_allowlist(db)
    response = await generate_college_web_search_answer(
        project_id=project_id,
        user_message=request.message,
        history=request.history,
        include_debug=request.include_debug,
        db=db
    )
    return response


@router.post("/projects/{project_id}/test", response_model=WebSearchTestResponse)
async def test_project_search_selection(
    project_id: str,
    payload: WebSearchTestRequest,
    db: Session = Depends(get_db)
):
    """
    Debug test tool for a specific college project:
    Inspects intent routing and OpenAI link selection without full text generation.
    """
    seed_poornima_allowlist(db)
    candidates, selected, intent_info, ai_reason, college_name = await select_and_fetch_college_sources(
        project_id=project_id,
        user_message=payload.query,
        history=[],
        db=db,
        max_sources=payload.max_sources or 3
    )

    return WebSearchTestResponse(
        query=payload.query,
        detected_intent=intent_info.get("intent", "general"),
        optimized_search_query=intent_info.get("search_query", ""),
        candidate_sources=candidates,
        selected_sources=[{
            "url": s.get("url"),
            "title": s.get("title"),
            "score": s.get("score"),
            "fetch_status": s.get("fetch_status")
        } for s in selected]
    )


# --- Backward-Compatible Endpoints (Mapped to Default Poornima Project) ---

@router.post("/chat", response_model=WebSearchChatResponse)
async def chat_web_search(
    request: WebSearchChatRequest,
    db: Session = Depends(get_db)
):
    """Legacy endpoint mapped to default Poornima project."""
    seed_poornima_allowlist(db)
    response = await generate_poornima_web_search_answer(
        user_message=request.message,
        history=request.history,
        include_debug=request.include_debug,
        db=db
    )
    return response


@router.get("/config", response_model=WebSearchConfigSchema)
def get_web_search_config(db: Session = Depends(get_db)):
    seed_poornima_allowlist(db)
    project = db.query(CollegeWebSearchProjectDB).filter(CollegeWebSearchProjectDB.id == "proj_poornima").first()
    total = db.query(CollegeWebSourceDB).filter(CollegeWebSourceDB.project_id == "proj_poornima").count()
    active = db.query(CollegeWebSourceDB).filter(CollegeWebSourceDB.project_id == "proj_poornima", CollegeWebSourceDB.is_enabled == 1).count()

    return WebSearchConfigSchema(
        id="poornima_config",
        college_name=project.college_name if project else "Poornima University",
        primary_domain=project.base_domain if project else "poornima.org",
        max_sources_per_query=project.max_sources_per_query if project else 3,
        status="ACTIVE",
        cache_ttl_seconds=600,
        total_sources_count=total,
        active_sources_count=active,
        updated_at=project.updated_at if project and project.updated_at else datetime.datetime.utcnow()
    )


@router.get("/sources", response_model=List[WebSearchSourceSchema])
def list_web_search_sources(
    category: Optional[str] = None,
    search: Optional[str] = None,
    db: Session = Depends(get_db)
):
    seed_poornima_allowlist(db)
    query = db.query(CollegeWebSourceDB).filter(CollegeWebSourceDB.project_id == "proj_poornima")

    if category and category != "All":
        query = query.filter(CollegeWebSourceDB.category == category)
    if search:
        term = f"%{search.strip()}%"
        query = query.filter(
            (CollegeWebSourceDB.title.ilike(term)) |
            (CollegeWebSourceDB.url.ilike(term)) |
            (CollegeWebSourceDB.category.ilike(term))
        )

    sources = query.order_by(CollegeWebSourceDB.category, CollegeWebSourceDB.title).all()
    return sources


@router.post("/test", response_model=WebSearchTestResponse)
async def test_web_search_selection(
    payload: WebSearchTestRequest,
    db: Session = Depends(get_db)
):
    return await test_project_search_selection(
        project_id="proj_poornima",
        payload=payload,
        db=db
    )
