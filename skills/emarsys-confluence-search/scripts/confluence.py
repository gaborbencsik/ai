#!/usr/bin/env python3
"""Bounded, read-only Emarsys and SAP Confluence CLI; stdlib + system curl."""

import argparse
import base64
from datetime import datetime
from html.parser import HTMLParser
import json
import os
import re
import selectors
import subprocess
import sys
import time
import unicodedata
from urllib.parse import unquote, urlencode, urlsplit

# Fixed per-instance authorization scope; no discovery or credential fallback.
PROFILES = {
    "emarsys": {"host": "emarsys.jira.com", "url_name": "CONFLUENCE_EMARSYS_URL",
                "email_name": "CONFLUENCE_EMARSYS_EMAIL",
                "token_name": "CONFLUENCE_EMARSYS_TOKEN", "auth_scheme": "basic"},
    "sap": {"host": "wiki.one.int.sap", "url_name": "CONFLUENCE_SAP_URL",
            "email_name": None, "token_name": "CONFLUENCE_SAP_TOKEN",
            "auth_scheme": "bearer"},
}
ALLOWED_BASE_PATH = "/wiki"
CURL = "/usr/bin/curl"
MAX_BYTES = 2 * 1024 * 1024
CONNECT_SECONDS = 10
TOTAL_SECONDS = 30
# All profiles' credentials and legacy names must be excluded, even when unused.
CHILD_ENV_REMOVE = ("CONFLUENCE_EMARSYS_EMAIL", "CONFLUENCE_EMARSYS_TOKEN",
                    "CONFLUENCE_SAP_TOKEN", "CONFLUENCE_SAP_EMAIL",
                    "CONFLUENCE_EMAIL", "CONFLUENCE_TOKEN", "SSLKEYLOGFILE")
MESSAGES = {
    "INVALID_INPUT": "Invalid arguments, selected instance URL or request; check --help and skill configuration limits.",
    "MISSING_CONFIG": "Missing selected-instance runtime prerequisites; check local status.",
    "ALL_INSTANCES_FAILED": "Both Confluence searches failed; inspect the sanitized per-instance errors.",
    "AUTH_FAILED": "Authentication rejected; stop without inspecting or repairing credentials.",
    "FORBIDDEN": "Access denied by permissions, scopes or policy.",
    "NOT_FOUND": "Page unavailable or not found; this may reflect denied access, not absence.",
    "RATE_LIMITED": "Rate limited; stop and try later only when appropriate. No automatic retry.",
    "NETWORK_ERROR": "TLS, connection or request timeout failure; TLS verification remains enabled.",
    "INVALID_RESPONSE": "Unexpected HTTP status, redirect or response schema.",
    "RESPONSE_TOO_LARGE": "Response exceeded the 2 MiB collection limit.",
}


class CLIError(Exception):
    def __init__(self, code, http_status=None, instances=None):
        super().__init__(code)  # Never retain upstream text or diagnostics in exceptions.
        self.code = code
        self.http_status = http_status
        self.instances = instances  # Only locally projected, sanitized aggregate statuses.


def profile_for(instance):
    if instance not in PROFILES:
        raise CLIError("INVALID_INPUT")
    return PROFILES[instance]


def missing_config_message(instance):
    profile = profile_for(instance)
    names = [profile["url_name"]]
    if profile["email_name"] is not None:
        names.append(profile["email_name"])
    names.append(profile["token_name"])
    return ("Requires python3, /usr/bin/curl and " + instance
            + " runtime variables: " + ", ".join(names) + ".")


class Site:
    """Validated runtime base URL; never inspect configuration during import."""

    def __init__(self, value, instance="emarsys"):
        self.instance = instance
        self.profile = profile_for(instance)
        if not isinstance(value, str) or not value:
            raise CLIError("INVALID_INPUT")
        decoded = unquote(value)
        if (any(c.isspace() for c in decoded)
                or any(unicodedata.category(c) in ("Cc", "Cf", "Cs") for c in decoded)
                or "\\" in decoded or "?" in value or "#" in value):
            raise CLIError("INVALID_INPUT")
        try:
            parts = urlsplit(value)
            allowed_paths = (ALLOWED_BASE_PATH, ALLOWED_BASE_PATH + "/")
            if instance == "sap":
                # Verified same-host application base; never follow an auth redirect.
                allowed_paths += ("", "/")
            if (parts.scheme != "https" or parts.netloc != self.profile["host"]
                    or parts.path not in allowed_paths
                    or parts.query or parts.fragment):
                raise CLIError("INVALID_INPUT")
        except ValueError:
            raise CLIError("INVALID_INPUT") from None
        self.path = parts.path.rstrip("/") or ALLOWED_BASE_PATH
        self.origin = parts.scheme + "://" + parts.netloc
        self.base = self.origin + self.path

    @classmethod
    def from_environment(cls, instance="emarsys", required=True):
        value = os.environ.get(profile_for(instance)["url_name"])
        if not value:
            if required:
                raise CLIError("MISSING_CONFIG")
            return None
        return cls(value, instance)


class Parser(argparse.ArgumentParser):
    def error(self, message):
        # argparse's message can contain arbitrary arguments, including secrets.
        raise CLIError("INVALID_INPUT")


def clean_literal(value, maximum):
    if (not isinstance(value, str) or not 1 <= len(value) <= maximum
            or not value.strip()
            or any(unicodedata.category(c) in ("Cc", "Cf", "Cs") for c in value)):
        raise CLIError("INVALID_INPUT")
    return value


def decimal_id(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]+", value):
        raise CLIError("INVALID_INPUT")
    return value


def integer_range(value, minimum, maximum):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]+", value):
        raise CLIError("INVALID_INPUT")
    try:
        number = int(value)
    except ValueError:
        raise CLIError("INVALID_INPUT") from None
    if not minimum <= number <= maximum:
        raise CLIError("INVALID_INPUT")
    return number


def lucene_literal(value):
    # Classic Lucene special characters and boolean operator tokens are literals.
    # Escaping the first letter makes AND/OR/NOT ordinary terms, not operators.
    return re.sub(r'\b(?:AND|OR|NOT)\b|[+\-!():^\[\]"{}~*?\\/|&]',
                  lambda match: "\\" + match.group(0), value)


def cql_literal(value):
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def search_url(site, query, space, limit):
    query = clean_literal(query, 500)
    cql = "type = page AND text ~ " + cql_literal(lucene_literal(query))
    if space is not None:
        cql += " AND space = " + cql_literal(clean_literal(space, 255))
    params = {"cql": cql, "limit": limit}
    if site.instance == "sap":
        path = "/rest/api/content/search"
    else:
        path = "/rest/api/search"
        params["includeArchivedSpaces"] = "false"
    return site.base + path + "?" + urlencode(params)


def read_url(site, page_id):
    page_id = decimal_id(page_id)
    if site.instance == "sap":
        return site.base + "/rest/api/content/" + page_id + "?expand=body.storage,version,space"
    return site.base + "/api/v2/pages/" + page_id + "?body-format=storage"


def citation(site, value):
    if not isinstance(value, str) or not value or value.startswith("//"):
        return None
    # Reject deceptive URL characters, including percent-encoded controls.
    decoded = unquote(value)
    if (any(c.isspace() for c in value)
            or any(unicodedata.category(c) in ("Cc", "Cf", "Cs") for c in decoded)
            or "\\" in decoded):
        return None
    try:
        if value.startswith("/"):
            value = (site.origin if value.startswith(site.path + "/") else site.base) + value
        elif not urlsplit(value).scheme:
            value = site.base + "/" + value
        parts = urlsplit(value)
        if (parts.scheme + "://" + parts.netloc != site.origin
                or not parts.path.startswith(site.path + "/") or "//" in parts.path
                or any(p in (".", "..") for p in unquote(parts.path).split("/"))):
            return None
    except ValueError:
        return None
    return value


class TextExtractor(HTMLParser):
    BLOCKS = {"p", "div", "br", "li", "ul", "ol", "tr", "td", "th", "table",
              "h1", "h2", "h3", "h4", "h5", "h6", "pre", "blockquote", "hr"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.suppressed = []

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"):
            self.suppressed.append(tag)
        elif not self.suppressed and tag in self.BLOCKS:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in self.suppressed:
            # Also recover conservatively from malformed nested markup.
            del self.suppressed[self.suppressed.index(tag):]
        elif not self.suppressed and tag in self.BLOCKS:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.suppressed:
            self.parts.append(data)


def plain_text(html):
    parser = TextExtractor()
    parser.feed(html)
    parser.close()
    # Retain useful paragraph/list/table boundaries without raw storage markup.
    lines = [re.sub(r"[^\S\n]+", " ", line).strip()
             for line in "".join(parser.parts).splitlines()]
    return "\n".join(line for line in lines if line)


def optional_string(value):
    if (isinstance(value, str) and value.strip()
            and not any(unicodedata.category(c) in ("Cc", "Cf", "Cs") for c in value)):
        return value
    return None


def optional_date(value):
    value = optional_string(value)
    if value is not None:
        try:
            datetime.fromisoformat(value.replace("Z", "+00:00"))
            return value
        except ValueError:
            pass
    return None


def usable_id(value):
    return isinstance(value, str) and re.fullmatch(r"[0-9]+", value) is not None


def content_citation(site, content):
    links = content.get("_links", {})
    if not isinstance(links, dict):
        return None
    # SAP content API may omit webui; never replace a present invalid/foreign link.
    if site.instance == "sap" and "webui" not in links and usable_id(content.get("id")):
        return citation(site, site.base + "/pages/viewpage.action?" + urlencode({
            "pageId": content["id"],
        }))
    return citation(site, links.get("webui"))


def project_search(site, data, limit, redact=None):
    if not isinstance(data, dict) or not isinstance(data.get("results"), list):
        raise CLIError("INVALID_RESPONSE", 200)
    links = data.get("_links", {})
    if not isinstance(links, dict):
        raise CLIError("INVALID_RESPONSE", 200)
    next_link = links.get("next")
    if next_link is not None and not isinstance(next_link, str):
        raise CLIError("INVALID_RESPONSE", 200)
    total = data.get("totalSize")
    if total is not None and (type(total) is not int or total < 0):
        raise CLIError("INVALID_RESPONSE", 200)
    results, skipped = [], 0
    for hit in data["results"]:
        if not isinstance(hit, dict):
            raise CLIError("INVALID_RESPONSE", 200)
        if site.instance == "sap":
            content, excerpt = hit, ""  # Unexpanded content search supplies no excerpt.
            url = content_citation(site, content)
            version = content.get("version")
            modified = version.get("when") if isinstance(version, dict) else None
            if content.get("type", "page") != "page":
                skipped += 1
                continue
        else:
            excerpt = hit.get("excerpt", "")
            if not isinstance(excerpt, str):
                raise CLIError("INVALID_RESPONSE", 200)
            content = hit.get("content")
            if not isinstance(content, dict):
                skipped += 1
                continue
            url = citation(site, hit.get("url"))
            modified = hit.get("lastModified")
        page_id = content.get("id")
        title = optional_string(content.get("title"))
        if (not usable_id(page_id) or title is None or url is None
                or (redact is not None and (redact(page_id) != page_id or redact(url) != url))):
            skipped += 1
            continue
        result = {"id": page_id, "title": title, "url": url,
                  "excerpt": plain_text(excerpt),
                  "modified_at": optional_date(modified)}
        if redact is not None:
            result = redact(result)
            result["modified_at"] = optional_date(result["modified_at"])
        result["excerpt"] = result["excerpt"][:1000]
        results.append(result)
    # Even a server that ignores the requested limit cannot enlarge local output.
    return {"results": results[:limit],
            "has_more": bool(next_link) or len(data["results"]) > limit
                        or (total is not None and total > len(data["results"])),
            "skipped_count": skipped}


def project_read(site, data, page_id, maximum, redact=None):
    if not isinstance(data, dict):
        raise CLIError("INVALID_RESPONSE", 200)
    body = data.get("body")
    storage = body.get("storage") if isinstance(body, dict) else None
    html = storage.get("value") if isinstance(storage, dict) else None
    url = content_citation(site, data)
    title = optional_string(data.get("title"))
    if ((site.instance == "sap" and data.get("type") != "page")
            or not usable_id(data.get("id")) or data["id"] != page_id
            or title is None or not isinstance(html, str) or url is None
            or (redact is not None and (redact(page_id) != page_id or redact(url) != url))):
        raise CLIError("INVALID_RESPONSE", 200)
    text = plain_text(html)
    version = data.get("version")
    version = version if isinstance(version, dict) else {}
    number = version.get("number")
    if site.instance == "sap":
        space = data.get("space")
        space_id = space.get("id") if isinstance(space, dict) else None
        if type(space_id) is int and space_id >= 0:
            space_id = str(space_id)  # Server/DC space IDs may be JSON integers.
        modified = version.get("when")
    else:
        space_id = data.get("spaceId")
        modified = version.get("createdAt")
    result = {"id": data["id"], "title": title, "url": url,
              "text": text, "truncated": False,
              "space_id": space_id if usable_id(space_id) else None,
              "status": optional_string(data.get("status")),
              "version": number if type(number) is int and number >= 1 else None,
              "modified_at": optional_date(modified)}
    if redact is not None:
        result = redact(result)
        result["modified_at"] = optional_date(result["modified_at"])
        if not usable_id(result["space_id"]):
            result["space_id"] = None
    result["truncated"] = len(result["text"]) > maximum
    result["text"] = result["text"][:maximum]
    return result


class Secrets:
    def __init__(self, instance="emarsys"):
        self.instance = instance
        profile = profile_for(instance)
        token = os.environ.get(profile["token_name"], "")
        email = (os.environ.get(profile["email_name"], "")
                 if profile["email_name"] is not None else None)
        if (not token or (email is not None and not email)
                or any(unicodedata.category(c) in ("Cc", "Cf", "Cs")
                       for c in (email or "") + token)):
            raise CLIError("MISSING_CONFIG")
        if instance == "sap":
            if any(c.isspace() for c in token):
                raise CLIError("MISSING_CONFIG")
            self.authorization = "Bearer " + token
            markers = {token, self.authorization}
        else:
            if ":" in email:
                raise CLIError("MISSING_CONFIG")
            pair = email + ":" + token
            encoded = base64.b64encode(pair.encode("utf-8")).decode("ascii")
            self.authorization = "Basic " + encoded
            markers = {email, token, pair, encoded, self.authorization}
        self.markers = sorted(markers, key=len, reverse=True)

    def redact(self, value):
        if isinstance(value, str):
            for marker in self.markers:
                value = value.replace(marker, "[REDACTED]")
            return value
        if isinstance(value, list):
            return [self.redact(item) for item in value]
        if isinstance(value, dict):
            return {key: self.redact(item) for key, item in value.items()}
        return value


def config_quote(value):
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def validate_endpoint(site, url):
    # Transport admits only the selected profile's two generated request shapes.
    from urllib.parse import parse_qs
    try:
        parts = urlsplit(url)
        if (parts.scheme + "://" + parts.netloc != site.origin or "#" in url
                or "\\" in url or any(c.isspace() for c in url)):
            raise CLIError("INVALID_INPUT")
        search_path = site.path + ("/rest/api/content/search" if site.instance == "sap"
                                   else "/rest/api/search")
        if parts.path == search_path:
            params = parse_qs(parts.query, strict_parsing=True)
            expected = {"cql", "limit"}
            if site.instance == "emarsys":
                expected.add("includeArchivedSpaces")
            if (set(params) == expected and all(len(values) == 1 for values in params.values())
                    and (site.instance == "sap" or params["includeArchivedSpaces"] == ["false"])
                    and params["cql"][0].startswith("type = page AND text ~ ")):
                integer_range(params["limit"][0], 1, 20)
                return
        shape = (r"/rest/api/content/[0-9]+\?expand=body\.storage,version,space"
                 if site.instance == "sap" else r"/api/v2/pages/[0-9]+\?body-format=storage")
        if re.fullmatch(re.escape(site.base) + shape, url):
            return
    except ValueError:
        pass
    raise CLIError("INVALID_INPUT")


def collect_curl(argv, config, env):
    """Collect at most 2 MiB + four status-trailer bytes; no stderr retention."""
    deadline = time.monotonic() + TOTAL_SECONDS
    try:
        process = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                   stderr=subprocess.DEVNULL, env=env, shell=False)
    except OSError:
        raise CLIError("MISSING_CONFIG") from None
    output = bytearray()
    try:
        # Nonblocking stdin as well as stdout avoids a pipe deadlock for long IDs.
        with selectors.DefaultSelector() as selector:
            for stream in (process.stdin, process.stdout):
                os.set_blocking(stream.fileno(), False)
            selector.register(process.stdin, selectors.EVENT_WRITE)
            selector.register(process.stdout, selectors.EVENT_READ)
            sent = 0
            while selector.get_map():
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise CLIError("NETWORK_ERROR")
                for key, _ in selector.select(remaining):
                    if key.fileobj is process.stdin:
                        try:
                            sent += os.write(key.fd, config[sent:sent + 8192])
                        except BrokenPipeError:
                            sent = len(config)
                        if sent == len(config):
                            selector.unregister(process.stdin)
                            process.stdin.close()
                    else:
                        chunk = os.read(key.fd, min(65536, MAX_BYTES + 5 - len(output)))
                        if not chunk:
                            selector.unregister(process.stdout)
                        else:
                            output.extend(chunk)
                            if len(output) > MAX_BYTES + 4:
                                raise CLIError("RESPONSE_TOO_LARGE")
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise CLIError("NETWORK_ERROR")
        try:
            code = process.wait(timeout=remaining)
        except subprocess.TimeoutExpired:
            raise CLIError("NETWORK_ERROR") from None
        return bytes(output), code
    finally:
        if process.poll() is None:
            process.kill()
        process.wait()
        for stream in (process.stdin, process.stdout):
            if not stream.closed:
                stream.close()


def request_json(site, url, secrets):
    if site.instance != secrets.instance:
        raise CLIError("INVALID_INPUT")
    validate_endpoint(site, url)
    if not os.path.isfile(CURL) or not os.access(CURL, os.X_OK):
        raise CLIError("MISSING_CONFIG")
    config = ("url = " + config_quote(url) + "\nheader = "
              + config_quote("Authorization: " + secrets.authorization)
              + '\nheader = "Accept: application/json"\n').encode("utf-8")
    env = {key: value for key, value in os.environ.items()
           if key not in CHILD_ENV_REMOVE}
    argv = [CURL, "--disable", "--config", "-", "--silent", "--request", "GET",
            "--proto", "=https", "--proto-redir", "=https", "--max-redirs", "0",
            "--no-netrc", "--connect-timeout", str(CONNECT_SECONDS),
            "--max-time", str(TOTAL_SECONDS), "--max-filesize", str(MAX_BYTES),
            "--write-out", "\n%{http_code}"]
    output, returncode = collect_curl(argv, config, env)
    body, separator, trailer = output.rpartition(b"\n")
    status = int(trailer) if separator and re.fullmatch(rb"[0-9]{3}", trailer) else None
    status = status if status and status >= 100 else None
    if len(body) > MAX_BYTES or returncode == 63:
        raise CLIError("RESPONSE_TOO_LARGE", status)
    if returncode:
        raise CLIError("NETWORK_ERROR", status)
    if status != 200:
        code = {400: "INVALID_INPUT", 401: "AUTH_FAILED", 403: "FORBIDDEN",
                404: "NOT_FOUND", 429: "RATE_LIMITED"}.get(status, "INVALID_RESPONSE")
        raise CLIError(code, status)
    try:
        return json.loads(body.decode("utf-8"), parse_constant=reject_json_constant)
    except (ValueError, UnicodeError, RecursionError):
        raise CLIError("INVALID_RESPONSE", status) from None


def reject_json_constant(value):
    raise ValueError  # NaN/Infinity are not valid JSON; never echo the value.


def make_parser():
    parser = Parser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--instance", choices=("all",) + tuple(PROFILES), action="append",
                        help="Search/status default all; read requires emarsys or sap. Specify once.")
    commands = parser.add_subparsers(dest="command", required=True, parser_class=Parser)
    status = commands.add_parser("status", help="Local prerequisites only; no authentication check.",
                                 allow_abbrev=False)
    search = commands.add_parser("search", help="Page-only plain-text search; no pagination.",
                                 allow_abbrev=False)
    search.add_argument("--query", required=True, help="1–500 Unicode code points; not raw CQL.")
    search.add_argument("--space", help="Single-instance search only; 1–255 code points.")
    search.add_argument("--emarsys-space", help="All-search Emarsys filter only; 1–255 code points.")
    search.add_argument("--sap-space", help="All-search SAP filter only; 1–255 code points.")
    search.add_argument("--limit", default="5", help="1–20 results per instance; default 5.")
    read = commands.add_parser("read", help="Read current page storage as plain text.",
                               allow_abbrev=False)
    read.add_argument("--id", required=True, help="ASCII decimal page ID.")
    read.add_argument("--max-chars", default="12000", help="1–50000 code points; default 12000.")
    for command in (status, search, read):
        command.add_argument("--instance", dest="command_instance", choices=("all",) + tuple(PROFILES),
                             action="append", help="Instance selection; specify only once overall.")
    return parser


def error_details(error, instance):
    message = (missing_config_message(instance) if error.code == "MISSING_CONFIG"
               else MESSAGES[error.code])
    return {"code": error.code, "message": message, "http_status": error.http_status}


def local_status(instance):
    profile = profile_for(instance)
    site = Site.from_environment(instance, required=False)
    return {"instance": instance, "auth_scheme": profile["auth_scheme"],
            "site": site.base if site is not None else None,
            "url_present": site is not None, "python_available": True,
            "curl_available": os.path.isfile(CURL) and os.access(CURL, os.X_OK),
            "email_present": (bool(os.environ.get(profile["email_name"]))
                              if profile["email_name"] is not None else None),
            "token_present": bool(os.environ.get(profile["token_name"])),
            "authentication": "not_checked"}


def all_status():
    statuses = {}
    for instance in PROFILES:
        try:
            statuses[instance] = {"status": local_status(instance), "error": None}
        except CLIError as error:
            statuses[instance] = {"status": None, "error": error_details(error, instance)}
    return {"instance": "all", "authentication": "not_checked", "instances": statuses}


def search_instance(instance, query, space, limit):
    site = Site.from_environment(instance)
    url = search_url(site, query, space, limit)
    secrets = Secrets(instance)
    return project_search(site, request_json(site, url, secrets), limit, secrets.redact)


def search_all(query, spaces, limit):
    results, statuses = [], {}
    successes = 0
    for instance in PROFILES:  # Sequential, one bounded attempt per profile; never a fallback.
        try:
            data = search_instance(instance, query, spaces[instance], limit)
        except CLIError as error:
            failure = error_details(error, instance)
        except Exception:
            failure = error_details(CLIError("INVALID_RESPONSE"), instance)
        else:
            successes += 1
            results.extend(dict(hit, instance=instance) for hit in data["results"])
            statuses[instance] = {"status": "ok", "result_count": len(data["results"]),
                                  "has_more": data["has_more"],
                                  "skipped_count": data["skipped_count"], "error": None}
            continue
        statuses[instance] = {"status": "error", "result_count": 0, "has_more": None,
                              "skipped_count": None, "error": failure}
    if not successes:
        raise CLIError("ALL_INSTANCES_FAILED", instances=statuses)
    return {"instance": "all", "results": results, "result_count": len(results),
            "instances": statuses, "partial": successes != len(PROFILES),
            "limit_per_instance": limit}


def main(argv=None):
    instance = "all"
    try:
        args = make_parser().parse_args(argv)
        instances = (args.instance or []) + (args.command_instance or [])
        if len(instances) > 1:
            raise CLIError("INVALID_INPUT")
        instance = instances[0] if instances else "all"
        if args.command == "status":
            result = all_status() if instance == "all" else local_status(instance)
        elif args.command == "search":
            limit = integer_range(args.limit, 1, 20)
            query = clean_literal(args.query, 500)
            if instance == "all":
                if args.space is not None:
                    raise CLIError("INVALID_INPUT")
                spaces = {"emarsys": args.emarsys_space, "sap": args.sap_space}
                for space in spaces.values():
                    if space is not None:
                        clean_literal(space, 255)
                result = search_all(query, spaces, limit)
            else:
                if args.emarsys_space is not None or args.sap_space is not None:
                    raise CLIError("INVALID_INPUT")
                result = search_instance(instance, query, args.space, limit)
        else:
            # Page IDs overlap across sites: reads must never infer or expand an instance.
            if instance == "all":
                raise CLIError("INVALID_INPUT")
            maximum = integer_range(args.max_chars, 1, 50000)
            site = Site.from_environment(instance)
            url = read_url(site, args.id)
            secrets = Secrets(instance)
            result = project_read(site, request_json(site, url, secrets), args.id, maximum,
                                  secrets.redact)
            result["instance"] = instance
        print(json.dumps(result, ensure_ascii=True, allow_nan=False))
        return 0
    except CLIError as error:
        payload = {"error": error_details(error, instance)}
        if error.instances is not None:
            payload.update({"instances": error.instances, "partial": False})
        print(json.dumps(payload), file=sys.stderr)
        return 2 if error.code == "INVALID_INPUT" else 1
    except (Exception, KeyboardInterrupt):
        # Never emit traceback, subprocess diagnostics, input or source content.
        payload = {"error": {"code": "INVALID_RESPONSE",
                             "message": MESSAGES["INVALID_RESPONSE"], "http_status": None}}
        print(json.dumps(payload), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
