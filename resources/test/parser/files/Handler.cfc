component output="false" {

    property name="userService" inject="UserService";

    remote struct function list(string status = "", numeric page = 1) returnformat="json" {
        var result = { ok: true, data: [], page: arguments.page };
        var sql = "SELECT id, total FROM orders";
        var params = {};
        if (len(arguments.status)) {
            sql &= " WHERE status = :status";
            params.status = { value: arguments.status, cfsqltype: "varchar" };
        }
        try {
            query name="local.rows" datasource="shop" params=params {
                echo(sql);
            }
            result.data = queryToArray(local.rows);
        } catch (database e) {
            result.ok = false;
            result.error = e.message;
        } catch (any e) {
            rethrow;
        }
        return result;
    }

    remote string function render(required numeric id) {
        var order = userService.getById(arguments.id);
        savecontent variable="local.html" {
            ```
            <cfoutput>
                <h1>Order #order.id#</h1>
                <cfif order.total GT 100><strong>big</strong></cfif>
            </cfoutput>
            ```
        }
        return local.html;
    }

    public void function fetchRemote(required string url) {
        http url=arguments.url method="get" result="local.res" timeout=5 {
            httpparam type="header" name="Accept" value="application/json";
        }
        if (local.res.status_code != 200) {
            throw(message = "fetch failed", type = "RemoteError", detail = local.res.fileContent);
        }
        transaction {
            try {
                queryExecute("UPDATE sync SET last = :now", { now: now() });
                transaction action="commit";
            } catch (any e) {
                transaction action="rollback";
            }
        }
        thread name="notify_#createUUID()#" action="run" url=arguments.url {
            writeLog(text = "fetched " & attributes.url);
        }
    }

    private numeric function parseCount(any value) {
        return isNumeric(arguments.value) ? int(arguments.value) : 0;
    }
}
