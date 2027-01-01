component {
    this.name = "shop_" & hash(getCurrentTemplatePath());
    this.applicationTimeout = createTimespan(1, 0, 0, 0);
    this.sessionManagement = true;
    this.sessionTimeout = createTimespan(0, 0, 30, 0);
    this.datasource = "shop";
    this.mappings["/models"] = expandPath("./models");
    this.mappings["/tests"] = getDirectoryFromPath(getCurrentTemplatePath()) & "tests";
    this.javaSettings = { loadPaths: ["./lib"], reloadOnChange: false };

    public boolean function onApplicationStart() {
        application.started = now();
        application.services = {
            users: new models.UserService("shop"),
            mail: createObject("component", "models.Mailer").init()
        };
        return true;
    }

    public void function onSessionStart() {
        session.cart = [];
        session.user = javacast("null", "");
    }

    public boolean function onRequestStart(required string targetPage) {
        if (structKeyExists(url, "reload") && url.reload == "secret") {
            lock scope="application" type="exclusive" timeout="10" {
                onApplicationStart();
            }
        }
        request.startTick = getTickCount();
        setting requesttimeout=60;
        return true;
    }

    public void function onRequestEnd() {
        var ms = getTickCount() - request.startTick;
        if (ms > 2000) {
            cflog(file = "slow", text = "#cgi.script_name# took #ms# ms");
        }
    }

    public void function onError(any exception, string eventName = "") {
        header statuscode=500;
        writeOutput("<h1>Something went wrong</h1>");
        if (application.keyExists("debug") && application.debug) {
            dump(var = arguments.exception, label = arguments.eventName);
        }
        abort;
    }

    public boolean function onMissingTemplate(string targetPage) {
        include "/errors/404.cfm";
        return true;
    }
}
